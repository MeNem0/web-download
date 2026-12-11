"""Look up an album's official tracklist and line a playlist up against it.

A YouTube playlist is an unreliable stand-in for an album: songs go missing,
appear twice, arrive out of order, and carry titles like "(Official Video)".
Comparing it against the catalogued release makes those problems visible before
anything is downloaded, and supplies the real per-track artist for compilations.
"""

from __future__ import annotations

import os
import re
import threading
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor, wait
from dataclasses import dataclass, field, replace
from typing import Any, Callable

import httpx

from artist_lookup import title_similarity

SEARCH_URL = "https://itunes.apple.com/search"
LOOKUP_URL = "https://itunes.apple.com/lookup"
DEEZER_URL = "https://api.deezer.com"
MUSICBRAINZ_URL = "https://musicbrainz.org/ws/2"
COVER_ART_ARCHIVE_URL = "https://coverartarchive.org/release-group"
SPOTIFY_API_URL = "https://api.spotify.com/v1"
SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token"
# MusicBrainz asks every client to identify itself, and throttles anonymous ones.
MUSICBRAINZ_HEADERS = {"User-Agent": "web-download-album-lookup/1.0 (self-hosted)"}
MUSICBRAINZ_MIN_INTERVAL = 1.1
REQUEST_TIMEOUT = 15.0
# Backup catalogues must not hold up a search that iTunes already answered.
SECONDARY_TIMEOUT = 10.0
# Longest a combined search waits before using whatever has answered.
SEARCH_DEADLINE = 6.0
# An album can legitimately be long (box sets, soundtracks).
MAX_ALBUM_TRACKS = 300
# Below this a source song is not the album track, just vaguely similar.
MIN_MATCH_SCORE = 0.62
# Music videos carry intros, so allow drift before runtime counts against a match.
DURATION_GRACE_MS = 25_000


@dataclass(frozen=True)
class AlbumTrack:
    number: int
    title: str
    artist: str
    duration_ms: int = 0
    # The same song's title in other regional catalogues (a Japanese release
    # listed as "ハルジオン" there and "Harujion" here); matching tries them all.
    alt_titles: tuple[str, ...] = ()

    def as_dict(self) -> dict[str, Any]:
        return {
            "number": self.number,
            "title": self.title,
            "artist": self.artist,
            "duration_ms": self.duration_ms,
        }


@dataclass(frozen=True)
class AlbumRef:
    id: str
    name: str
    artist: str
    year: str = ""
    artwork_url: str = ""
    track_count: int = 0
    tracks: tuple[AlbumTrack, ...] = field(default_factory=tuple)
    # Which catalogue this came from, and the same release's ids in the others,
    # tried in order if the first has no tracklist.
    source: str = "itunes"
    alt_ids: tuple[str, ...] = ()
    # Position in its own catalogue's results; lower means a closer name match.
    rank: int = 0

    @property
    def is_various_artists(self) -> bool:
        """Whether the catalogue calls this a compilation.

        Counting distinct track artists would be wrong: an ordinary album
        credits its featured guests per track without being a compilation.
        """
        return "various" in self.artist.lower()

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "artist": self.artist,
            "year": self.year,
            "artwork_url": self.artwork_url,
            "track_count": self.track_count or len(self.tracks),
            "various_artists": self.is_various_artists,
            "source": self.source,
            "tracks": [t.as_dict() for t in self.tracks],
        }


def _upgrade_artwork(url: str) -> str:
    return re.sub(r"\d+x\d+bb", "600x600bb", (url or "").strip(), count=1)


def _get(
    url: str,
    params: dict[str, Any] | None = None,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = REQUEST_TIMEOUT,
) -> dict[str, Any]:
    with httpx.Client(timeout=timeout, headers=headers) as client:
        response = client.get(url, params=params)
        response.raise_for_status()
        return response.json()


# Searches and tracklists repeat constantly (typing, retrying, re-reviewing), and
# MusicBrainz in particular is throttled, so keep recent answers for a while.
CACHE_TTL_SECONDS = 600.0
CACHE_MAX_ENTRIES = 256
_cache: dict[tuple[Any, ...], tuple[float, Any]] = {}
_cache_lock = threading.Lock()


def _cached(key: tuple[Any, ...], producer: Callable[[], Any]) -> Any:
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < CACHE_TTL_SECONDS:
            return hit[1]
    value = producer()
    if value:  # an empty answer may just be a hiccup; ask again next time
        with _cache_lock:
            if len(_cache) >= CACHE_MAX_ENTRIES:
                _cache.pop(min(_cache, key=lambda k: _cache[k][0]))
            _cache[key] = (now, value)
    return value


def _join_credit(credit: list[dict[str, Any]] | None) -> str:
    """MusicBrainz artist-credit -> "A & B" using its own join phrases."""
    parts: list[str] = []
    for entry in credit or []:
        parts.append(str(entry.get("name") or (entry.get("artist") or {}).get("name") or ""))
        parts.append(str(entry.get("joinphrase") or ""))
    return "".join(parts).strip()


def _numbered(items: list[tuple[str, str, int]]) -> tuple[AlbumTrack, ...]:
    """(title, artist, duration_ms) in play order -> tracks numbered across discs."""
    return tuple(
        AlbumTrack(number=idx, title=title, artist=artist, duration_ms=duration)
        for idx, (title, artist, duration) in enumerate(items, start=1)
        if title
    )


def _search_itunes(term: str, limit: int) -> list[AlbumRef]:
    payload = _get(
        SEARCH_URL,
        {"term": term, "media": "music", "entity": "album", "limit": max(1, min(limit, 25))},
    )
    out: list[AlbumRef] = []
    for item in payload.get("results") or []:
        collection_id = str(item.get("collectionId") or "").strip()
        name = str(item.get("collectionName") or "").strip()
        if not collection_id or not name:
            continue
        out.append(
            AlbumRef(
                id=collection_id,
                name=name,
                artist=str(item.get("artistName") or "").strip(),
                year=str(item.get("releaseDate") or "")[:4],
                artwork_url=_upgrade_artwork(str(item.get("artworkUrl100") or "")),
                track_count=int(item.get("trackCount") or 0),
                source="itunes",
                rank=len(out),
            )
        )
    return out


def _search_deezer(term: str, limit: int) -> list[AlbumRef]:
    payload = _get(
        f"{DEEZER_URL}/search/album",
        {"q": term, "limit": max(1, min(limit, 25))},
        timeout=SECONDARY_TIMEOUT,
    )
    out: list[AlbumRef] = []
    for item in payload.get("data") or []:
        ident = str(item.get("id") or "").strip()
        name = str(item.get("title") or "").strip()
        if not ident or not name:
            continue
        out.append(
            AlbumRef(
                id=f"dz:{ident}",
                name=name,
                artist=str((item.get("artist") or {}).get("name") or "").strip(),
                artwork_url=str(item.get("cover_xl") or item.get("cover_big") or ""),
                track_count=int(item.get("nb_tracks") or 0),
                source="deezer",
                rank=len(out),
            )
        )
    return out


def _fetch_deezer(raw_id: str) -> AlbumRef | None:
    head = _get(f"{DEEZER_URL}/album/{raw_id}", timeout=SECONDARY_TIMEOUT)
    if head.get("error") or not head.get("title"):
        return None
    listing = _get(
        f"{DEEZER_URL}/album/{raw_id}/tracks",
        {"limit": MAX_ALBUM_TRACKS},
        timeout=SECONDARY_TIMEOUT,
    )
    items = sorted(
        listing.get("data") or [],
        key=lambda t: (int(t.get("disk_number") or 1), int(t.get("track_position") or 0)),
    )
    tracks = _numbered(
        [
            (
                str(t.get("title") or "").strip(),
                str((t.get("artist") or {}).get("name") or "").strip(),
                int(t.get("duration") or 0) * 1000,
            )
            for t in items
        ]
    )
    return AlbumRef(
        id=f"dz:{raw_id}",
        name=str(head.get("title") or "").strip(),
        artist=str((head.get("artist") or {}).get("name") or "").strip(),
        year=str(head.get("release_date") or "")[:4],
        artwork_url=str(head.get("cover_xl") or head.get("cover_big") or ""),
        track_count=len(tracks) or int(head.get("nb_tracks") or 0),
        tracks=tracks,
        source="deezer",
    )


_musicbrainz_lock = threading.Lock()
_musicbrainz_last_call = 0.0


def _musicbrainz_get(path: str, params: dict[str, Any]) -> dict[str, Any]:
    """MusicBrainz allows about one request a second, so space them out."""
    global _musicbrainz_last_call
    with _musicbrainz_lock:
        wait = MUSICBRAINZ_MIN_INTERVAL - (time.monotonic() - _musicbrainz_last_call)
        if wait > 0:
            time.sleep(wait)
        try:
            return _get(
                f"{MUSICBRAINZ_URL}/{path}",
                {**params, "fmt": "json"},
                headers=MUSICBRAINZ_HEADERS,
                timeout=SECONDARY_TIMEOUT,
            )
        finally:
            _musicbrainz_last_call = time.monotonic()


def _search_musicbrainz(term: str, limit: int) -> list[AlbumRef]:
    # Every word has to be in the title or the artist, so "radiohead kid a" works.
    words = [w for w in re.sub(r'[+\-&|!(){}\[\]^"~*?:\\/]', " ", term).split() if w][:8]
    if not words:
        return []
    query = " AND ".join(f"(releasegroup:{w} OR artist:{w})" for w in words)
    payload = _musicbrainz_get("release-group", {"query": query, "limit": max(1, min(limit, 25))})
    out: list[AlbumRef] = []
    for item in payload.get("release-groups") or []:
        ident = str(item.get("id") or "").strip()
        name = str(item.get("title") or "").strip()
        if not ident or not name or item.get("primary-type") == "Single":
            continue
        out.append(
            AlbumRef(
                id=f"mb:{ident}",
                name=name,
                artist=_join_credit(item.get("artist-credit")),
                year=str(item.get("first-release-date") or "")[:4],
                artwork_url=f"{COVER_ART_ARCHIVE_URL}/{ident}/front-500",
                source="musicbrainz",
                rank=len(out),
            )
        )
    return out


def _fetch_musicbrainz(raw_id: str) -> AlbumRef | None:
    params = {
        "release-group": raw_id,
        "inc": "recordings+artist-credits+release-groups",
        "limit": 10,
    }
    releases = (_musicbrainz_get("release", {**params, "status": "official"})).get("releases") or []
    if not releases:
        releases = (_musicbrainz_get("release", params)).get("releases") or []

    def _count(release: dict[str, Any]) -> int:
        return sum(len(m.get("tracks") or []) for m in release.get("media") or [])

    counts = [c for c in (_count(r) for r in releases) if c]
    if not counts:
        return None
    head = releases[0].get("release-group") or {}
    # A release group mixes standard, deluxe and regional pressings; the most
    # common length is the plain album, and the earliest of those is the original.
    common = max(set(counts), key=lambda c: (counts.count(c), -c))
    chosen = min(
        (r for r in releases if _count(r) == common),
        key=lambda r: str(r.get("date") or "9999"),
    )
    album_artist = _join_credit(chosen.get("artist-credit"))
    items: list[tuple[str, str, int]] = []
    for medium in sorted(chosen.get("media") or [], key=lambda m: int(m.get("position") or 0)):
        for t in medium.get("tracks") or []:
            recording = t.get("recording") or {}
            items.append(
                (
                    str(t.get("title") or recording.get("title") or "").strip(),
                    _join_credit(t.get("artist-credit")) or album_artist,
                    int(t.get("length") or recording.get("length") or 0),
                )
            )
    tracks = _numbered(items)
    return AlbumRef(
        id=f"mb:{raw_id}",
        name=str(head.get("title") or chosen.get("title") or "").strip(),
        artist=album_artist,
        year=str(head.get("first-release-date") or chosen.get("date") or "")[:4],
        artwork_url=f"{COVER_ART_ARCHIVE_URL}/{raw_id}/front-500",
        track_count=len(tracks),
        tracks=tracks,
        source="musicbrainz",
    )


# Spotify is optional: it needs a free developer app's client id and secret.
_spotify_token_cache: dict[str, Any] = {"token": "", "expires": 0.0}
_spotify_lock = threading.Lock()


def spotify_configured() -> bool:
    return bool(
        os.environ.get("SPOTIFY_CLIENT_ID", "").strip()
        and os.environ.get("SPOTIFY_CLIENT_SECRET", "").strip()
    )


def _spotify_token() -> str:
    with _spotify_lock:
        if _spotify_token_cache["token"] and time.monotonic() < _spotify_token_cache["expires"]:
            return str(_spotify_token_cache["token"])
        with httpx.Client(timeout=SECONDARY_TIMEOUT) as client:
            response = client.post(
                SPOTIFY_TOKEN_URL,
                data={"grant_type": "client_credentials"},
                auth=(
                    os.environ.get("SPOTIFY_CLIENT_ID", "").strip(),
                    os.environ.get("SPOTIFY_CLIENT_SECRET", "").strip(),
                ),
            )
            response.raise_for_status()
            payload = response.json()
        _spotify_token_cache["token"] = payload["access_token"]
        _spotify_token_cache["expires"] = time.monotonic() + max(60, int(payload.get("expires_in") or 3600) - 60)
        return str(_spotify_token_cache["token"])


def _spotify_get(url: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    return _get(
        url,
        params,
        headers={"Authorization": f"Bearer {_spotify_token()}"},
        timeout=SECONDARY_TIMEOUT,
    )


def _spotify_artists(item: dict[str, Any]) -> str:
    return ", ".join(str(a.get("name") or "").strip() for a in item.get("artists") or [] if a.get("name"))


def _search_spotify(term: str, limit: int) -> list[AlbumRef]:
    payload = _spotify_get(
        f"{SPOTIFY_API_URL}/search", {"q": term, "type": "album", "limit": max(1, min(limit, 10))}
    )
    out: list[AlbumRef] = []
    for item in (payload.get("albums") or {}).get("items") or []:
        ident = str(item.get("id") or "").strip()
        name = str(item.get("name") or "").strip()
        if not ident or not name:
            continue
        images = item.get("images") or []
        out.append(
            AlbumRef(
                id=f"sp:{ident}",
                name=name,
                artist=_spotify_artists(item),
                year=str(item.get("release_date") or "")[:4],
                artwork_url=str(images[0].get("url") or "") if images else "",
                track_count=int(item.get("total_tracks") or 0),
                source="spotify",
                rank=len(out),
            )
        )
    return out


def _fetch_spotify(raw_id: str) -> AlbumRef | None:
    head = _spotify_get(f"{SPOTIFY_API_URL}/albums/{raw_id}")
    if not head.get("name"):
        return None
    listing = head.get("tracks") or {}
    items = list(listing.get("items") or [])
    next_url = listing.get("next")
    while next_url and len(items) < MAX_ALBUM_TRACKS:
        page = _spotify_get(next_url)
        items.extend(page.get("items") or [])
        next_url = page.get("next")
    items.sort(key=lambda t: (int(t.get("disc_number") or 1), int(t.get("track_number") or 0)))
    tracks = _numbered(
        [
            (str(t.get("name") or "").strip(), _spotify_artists(t), int(t.get("duration_ms") or 0))
            for t in items
        ]
    )
    images = head.get("images") or []
    return AlbumRef(
        id=f"sp:{raw_id}",
        name=str(head.get("name") or "").strip(),
        artist=_spotify_artists(head),
        year=str(head.get("release_date") or "")[:4],
        artwork_url=str(images[0].get("url") or "") if images else "",
        track_count=len(tracks) or int(head.get("total_tracks") or 0),
        tracks=tracks,
        source="spotify",
    )


# Earlier entries win when the same album is found in several catalogues:
# iTunes also supplies regional titles, Spotify and Deezer have complete
# tracklists, MusicBrainz is the broad fallback for obscure releases.
_PROVIDER_ORDER = ("itunes", "spotify", "deezer", "musicbrainz")
_SEARCHERS: dict[str, Callable[[str, int], list[AlbumRef]]] = {
    "itunes": _search_itunes,
    "spotify": _search_spotify,
    "deezer": _search_deezer,
    "musicbrainz": _search_musicbrainz,
}


def _identity(album: AlbumRef) -> str:
    """Key that is the same for one release listed in different catalogues."""

    def _flat(text: str) -> str:
        plain = unicodedata.normalize("NFKD", text or "")
        plain = "".join(ch for ch in plain if not unicodedata.combining(ch))
        return re.sub(r"[\W_]+", "", plain.lower())

    return f"{_flat(album.name)}|{_flat(album.artist)[:5]}"


def _merge_catalogues(per_source: dict[str, list[AlbumRef]]) -> list[AlbumRef]:
    """Interleave catalogues by rank and fold the same album into one entry."""
    interleaved: list[AlbumRef] = []
    depth = max((len(v) for v in per_source.values()), default=0)
    for rank in range(depth):
        for source in _PROVIDER_ORDER:
            results = per_source.get(source) or []
            if rank < len(results):
                interleaved.append(results[rank])

    groups: dict[str, list[AlbumRef]] = {}
    for album in interleaved:
        groups.setdefault(_identity(album), []).append(album)

    merged: list[AlbumRef] = []
    for group in groups.values():
        group.sort(key=lambda a: _PROVIDER_ORDER.index(a.source))
        primary = group[0]
        artwork = next(
            (a.artwork_url for a in group if a.artwork_url and a.source != "musicbrainz"),
            next((a.artwork_url for a in group if a.artwork_url), ""),
        )
        merged.append(
            replace(
                primary,
                year=next((a.year for a in group if a.year), ""),
                artwork_url=artwork,
                track_count=next((a.track_count for a in group if a.track_count), 0),
                alt_ids=tuple(a.id for a in group[1:]),
                rank=min(a.rank for a in group),
            )
        )
    merged.sort(key=lambda a: a.rank)  # stable, so catalogue order breaks ties
    return merged


def _search_all(term: str, limit: int) -> list[AlbumRef]:
    searchers = {
        name: fn
        for name, fn in _SEARCHERS.items()
        if name != "spotify" or spotify_configured()
    }
    results: dict[str, list[AlbumRef]] = {}
    errors: list[Exception] = []

    def _run(name: str) -> None:
        try:
            results[name] = searchers[name](term, limit)
        except Exception as exc:  # noqa: BLE001 - one catalogue down is not fatal
            errors.append(exc)

    # A slow backup catalogue shouldn't stall the answer the others already gave.
    pool = ThreadPoolExecutor(max_workers=len(searchers))
    try:
        futures = [pool.submit(_run, name) for name in searchers]
        wait(futures, timeout=SEARCH_DEADLINE)
    finally:
        pool.shutdown(wait=False)
    if not results and not errors:
        errors.append(TimeoutError("Album catalogues took too long to answer"))
    if not results and errors:
        raise errors[0]

    def _relevance(album: AlbumRef) -> float:
        # Catalogues rank by their own idea of popularity; order by how well the
        # name (or "artist name") actually matches what was typed.
        best = max(
            title_similarity(term, text)
            for text in (album.name, f"{album.artist} {album.name}", f"{album.name} {album.artist}")
        )
        return best - RANK_PENALTY * album.rank

    merged = _merge_catalogues(dict(results))
    merged.sort(key=_relevance, reverse=True)
    return merged


def search_albums(query: str, *, limit: int = 8) -> list[AlbumRef]:
    """Album candidates for a name from every catalogue, without tracklists."""
    term = (query or "").strip()
    if len(term) < 2:
        return []
    limit = max(1, min(limit, 25))
    found = _cached(("search", term.lower(), limit), lambda: _search_all(term, limit))
    return list(found)[:limit]


# Regional storefronts whose titles differ from the default (US) listing.
ALT_STOREFRONTS = ("jp", "kr", "tw")


def _storefront_titles(collection_id: str, country: str) -> dict[int, str]:
    """Track number -> title as listed in ``country``'s catalogue; {} if absent."""
    try:
        payload = _get(
            LOOKUP_URL,
            {"id": collection_id, "entity": "song", "limit": MAX_ALBUM_TRACKS, "country": country},
        )
    except Exception:  # noqa: BLE001 - alternates are a bonus, never required
        return {}
    titles: dict[int, str] = {}
    for item in payload.get("results") or []:
        if item.get("wrapperType") == "track" or item.get("kind") == "song":
            number = int(item.get("trackNumber") or 0)
            title = str(item.get("trackName") or "").strip()
            if number and title:
                titles[number] = title
    return titles


def with_alternate_titles(album: AlbumRef) -> AlbumRef:
    """Attach each track's titles from other regional catalogues.

    Only a catalogue with the same number of tracks is used, so a differently
    edited regional release can't attach the wrong song to a track.
    """
    # Storefront lookups are keyed by an iTunes collection id.
    if not album.tracks or not album.id.isdigit():
        return album
    with ThreadPoolExecutor(max_workers=len(ALT_STOREFRONTS)) as pool:
        listings = list(pool.map(lambda c: _storefront_titles(album.id, c), ALT_STOREFRONTS))
    listings = [titles for titles in listings if len(titles) == len(album.tracks)]
    if not listings:
        return album

    tracks = []
    for track in album.tracks:
        alts: list[str] = []
        for titles in listings:
            alt = titles.get(track.number)
            if alt and alt != track.title and alt not in alts:
                alts.append(alt)
        tracks.append(replace(track, alt_titles=tuple(alts)) if alts else track)
    return replace(album, tracks=tuple(tracks))


def fetch_album(collection_id: str, *, alternates: bool = True) -> AlbumRef | None:
    """Full album with its official tracklist, from whichever catalogue owns the id.

    Ids from iTunes are bare numbers; the others carry a prefix (``dz:``,
    ``mb:``, ``sp:``).
    """
    ident = str(collection_id or "").strip()
    if not ident:
        return None
    prefix, _sep, raw = ident.partition(":")
    other = {"dz": _fetch_deezer, "mb": _fetch_musicbrainz, "sp": _fetch_spotify}.get(prefix)
    if other is not None and raw:
        return _cached(("album", ident), lambda: other(raw))
    if prefix != ident:
        return None
    return _cached(("album", ident, alternates), lambda: _fetch_itunes(ident, alternates=alternates))


def _fetch_itunes(ident: str, *, alternates: bool = True) -> AlbumRef | None:
    payload = _get(
        LOOKUP_URL,
        {"id": ident, "entity": "song", "limit": MAX_ALBUM_TRACKS},
    )
    results = payload.get("results") or []
    if not results:
        return None

    header: dict[str, Any] | None = None
    tracks: list[AlbumTrack] = []
    for item in results:
        if item.get("wrapperType") == "collection" or item.get("collectionType"):
            header = item
            continue
        if item.get("wrapperType") == "track" or item.get("kind") == "song":
            title = str(item.get("trackName") or "").strip()
            if not title:
                continue
            tracks.append(
                AlbumTrack(
                    number=int(item.get("trackNumber") or len(tracks) + 1),
                    title=title,
                    artist=str(item.get("artistName") or "").strip(),
                    duration_ms=int(item.get("trackTimeMillis") or 0),
                )
            )
    if header is None and not tracks:
        return None

    header = header or {}
    tracks.sort(key=lambda t: t.number)
    album = AlbumRef(
        id=ident,
        name=str(header.get("collectionName") or "").strip(),
        artist=str(header.get("artistName") or "").strip(),
        year=str(header.get("releaseDate") or "")[:4],
        artwork_url=_upgrade_artwork(str(header.get("artworkUrl100") or "")),
        track_count=int(header.get("trackCount") or len(tracks)),
        tracks=tuple(tracks),
    )
    return with_alternate_titles(album) if alternates else album


# Fetching a tracklist costs a request each, so only probe the top few.
MAX_ALBUM_PROBES = 4

# Re-recorded knock-offs copy a famous album's name exactly, so they beat the
# real release on title alone — the real one usually carries a suffix like
# "(Original Motion Picture Soundtrack)". Their giveaway is the performer.
DERIVATIVE_HINTS = (
    "karaoke",
    "tribute",
    "cover band",
    "covers",
    "piano",
    "instrumental",
    "lullaby",
    "8-bit",
    "8 bit",
    "string quartet",
    "made famous",
    "hit crew",
    "renditions",
    "music box",
    "workout",
    "meditation",
    "sleep",
    "study",
)
# Each step down iTunes' own relevance ranking costs this much, which settles
# near-ties in favour of the release people actually mean.
RANK_PENALTY = 0.03


def _is_single(candidate: AlbumRef) -> bool:
    """A one-track single or EP, which no album playlist should match."""
    name = candidate.name.lower()
    if name.endswith("- single") or name.endswith("- ep"):
        return True
    return candidate.track_count == 1


def _is_derivative(candidate: AlbumRef, query: str) -> bool:
    """A re-recording pretending to be the real album."""
    haystack = f"{candidate.artist} {candidate.name}".lower()
    asked = query.lower()
    return any(hint in haystack and hint not in asked for hint in DERIVATIVE_HINTS)


def _candidate_score(
    name: str,
    candidate: AlbumRef,
    hint: str,
    various: bool,
    rank: int = 0,
) -> float:
    score = title_similarity(name, candidate.name)
    if hint and title_similarity(hint, candidate.artist) > 0.8:
        score += 0.15
    if various and "various" in candidate.artist.lower():
        score += 0.15
    if _is_derivative(candidate, f"{hint} {name}"):
        score -= 0.6
    return score - RANK_PENALTY * rank


# A candidate this close needs no further searching.
GOOD_MATCH_SCORE = 0.85
_EDITION_NOISE_RE = re.compile(
    r"\s*[\(\[][^\)\]]*[\)\]]"
    r"|\s*[-–—:]\s*(?:deluxe|remaster|expanded|anniversary|special|bonus|limited)\b.*$"
    r"|\b(?:deluxe|remastered|expanded|anniversary)(?:\s+(?:edition|version))?\b",
    re.IGNORECASE,
)


def _search_terms(hint: str, name: str) -> list[str]:
    """Search phrasings from most to least specific, without repeats."""
    plain = re.sub(r"\s+", " ", _EDITION_NOISE_RE.sub(" ", name)).strip()
    terms = [
        f"{hint} {name}".strip(),
        name,
        f"{hint} {plain}".strip() if plain else "",
        plain,
    ]
    out: list[str] = []
    for term in terms:
        if len(term) >= 2 and term.lower() not in (t.lower() for t in out):
            out.append(term)
    return out


def find_album(
    album: str,
    artist: str = "",
    *,
    collection_id: str = "",
    various: bool = False,
) -> AlbumRef | None:
    """Best catalogued release for a name, with its tracklist.

    Tries several candidates because the closest name is often a knock-off
    compilation with no listed songs.
    """
    if collection_id:
        found = fetch_album(collection_id)
        return found if found and found.tracks else found

    name = (album or "").strip()
    if not name:
        return None
    hint = (artist or "").strip()
    # "Various Artists" is a placeholder, not a searchable performer.
    if "various" in hint.lower():
        various = True
        hint = ""

    asked_single = "single" in name.lower() or " ep" in name.lower()

    def _rank(pool: list[AlbumRef]) -> list[tuple[float, AlbumRef]]:
        if not asked_single:
            pool = [c for c in pool if not _is_single(c)] or pool
        scored = [(_candidate_score(name, c, hint, various, c.rank), c) for c in pool]
        scored.sort(key=lambda pair: pair[0], reverse=True)
        return scored

    # A catalogue that spells the album differently only turns up for a simpler
    # query, so keep widening until something close enough is found.
    candidates: list[AlbumRef] = []
    seen: set[str] = set()
    scored: list[tuple[float, AlbumRef]] = []
    failure: Exception | None = None
    for term in _search_terms(hint, name):
        try:
            found = search_albums(term, limit=25)
        except Exception as exc:  # noqa: BLE001 - another phrasing may still work
            failure = exc
            continue
        for candidate in found:
            if candidate.id not in seen:
                seen.add(candidate.id)
                candidates.append(candidate)
        scored = _rank(candidates)
        if scored and scored[0][0] >= GOOD_MATCH_SCORE:
            break
    if not candidates:
        if failure is not None:
            raise failure
        return None
    if scored[0][0] < 0.6:
        return None
    ranked = [c for _score, c in scored]

    for candidate in ranked[:MAX_ALBUM_PROBES]:
        # The same release is often listed in several catalogues; if one has no
        # tracklist another usually does.
        for ident in (candidate.id, *candidate.alt_ids):
            try:
                found = fetch_album(ident, alternates=False)
            except Exception:  # noqa: BLE001 - try the next listing
                continue
            if found and found.tracks:
                # Alternates cost extra requests, so only the winner gets them.
                return with_alternate_titles(found)
    return None


def _pair_score(
    album_track: AlbumTrack,
    source_title: str,
    source_duration_ms: int,
) -> float:
    score = max(
        title_similarity(title, source_title)
        for title in (album_track.title, *album_track.alt_titles)
    )
    if score < MIN_MATCH_SCORE:
        return 0.0
    if album_track.duration_ms and source_duration_ms:
        delta = abs(album_track.duration_ms - source_duration_ms)
        if delta <= DURATION_GRACE_MS:
            score += 0.3 * (1 - delta / DURATION_GRACE_MS)
        else:
            score -= 0.2
    return score


def match_playlist(
    album: AlbumRef,
    sources: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Line album tracks up with playlist entries, best pairs first.

    Greedy on the strongest pair overall rather than in album order, so one
    weak early guess cannot steal the song a later track needed.
    """
    pairs: list[tuple[float, int, int]] = []
    for a_idx, track in enumerate(album.tracks):
        for s_idx, source in enumerate(sources):
            score = _pair_score(
                track,
                str(source.get("title") or ""),
                int(source.get("duration_ms") or 0),
            )
            if score > 0:
                pairs.append((score, a_idx, s_idx))
    pairs.sort(reverse=True)

    taken_album: dict[int, tuple[int, float]] = {}
    taken_source: set[int] = set()
    for score, a_idx, s_idx in pairs:
        if a_idx in taken_album or s_idx in taken_source:
            continue
        taken_album[a_idx] = (s_idx, score)
        taken_source.add(s_idx)

    rows: list[dict[str, Any]] = []
    for a_idx, track in enumerate(album.tracks):
        hit = taken_album.get(a_idx)
        source = sources[hit[0]] if hit else None
        rows.append(
            {
                "kind": "matched" if source else "missing",
                "number": track.number,
                # Position in the album, so the UI can re-assign songs by row.
                "album_index": a_idx,
                "album_track": track.as_dict(),
                "source": source,
                "score": round(hit[1], 3) if hit else 0.0,
                "include": bool(source),
            }
        )

    # Anything the album does not account for: bonus tracks, intros, duplicates.
    extra_number = len(album.tracks)
    for s_idx, source in enumerate(sources):
        if s_idx in taken_source:
            continue
        extra_number += 1
        rows.append(
            {
                "kind": "extra",
                "number": extra_number,
                "album_index": None,
                "album_track": None,
                "source": source,
                "score": 0.0,
                "include": False,
            }
        )
    return rows
