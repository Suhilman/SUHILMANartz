import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styled, { css, keyframes } from 'styled-components';
import {
  FaHeart, FaRegHeart, FaPlay, FaPause, FaStepBackward, FaStepForward, FaSearch,
  FaVolumeUp, FaVolumeMute, FaExternalLinkAlt, FaRedo, FaTv, FaBroadcastTower, FaTimes,
} from 'react-icons/fa';
import { LANG_LABELS } from './channels';

/* ================================================================== */
/* small hooks                                                         */
/* ================================================================== */

const useStoredState = (key, initial) => {
  const [value, setValue] = useState(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? initial : JSON.parse(raw);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
  }, [key, value]);
  return [value, setValue];
};

const useFavorites = (kind) => {
  const [list, setList] = useStoredState(`live-${kind}-favorites`, []);
  const favs = useMemo(() => new Set(list), [list]);
  const toggle = useCallback(
    (id) => setList((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id])),
    [setList]
  );
  return [favs, toggle];
};

/* ================================================================== */
/* logo / monogram                                                     */
/* ================================================================== */

const MONO_SKIP = /^(radio|fm|am|the|tv)$/i;
const monogram = (name) => {
  const words = name.replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  const core = words.filter((w) => !MONO_SKIP.test(w) && !/^\d+$/.test(w));
  const pick = core.length ? core : words;
  if (pick[0] && pick[0].length <= 4 && pick[0] === pick[0].toUpperCase()) return pick[0];
  if (pick.length === 1) return pick[0].slice(0, 2).toUpperCase();
  return pick.slice(0, 2).map((w) => w[0]).join('').toUpperCase();
};

const HUES = [
  ['#5cc8d6', '#0891b2'], ['#9b87f5', '#6d28d9'], ['#e8789b', '#be185d'],
  ['#38bdf8', '#6366f1'], ['#34d399', '#0d9488'], ['#f59e0b', '#ea580c'],
];
const hueFor = (name) => {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return HUES[h % HUES.length];
};

export const Logo = ({ channel, size = 'md' }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [channel.logo]);
  if (channel.logo && !failed) {
    return (
      <Plate $size={size} $dark={channel.darkPlate}>
        <img src={channel.logo} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      </Plate>
    );
  }
  const [a, b] = hueFor(channel.name);
  return (
    <Plate $size={size} $mono style={{ background: `linear-gradient(135deg, ${a}, ${b})` }} aria-hidden>
      <span>{monogram(channel.name)}</span>
    </Plate>
  );
};

/* ================================================================== */
/* search + filter chips                                               */
/* ================================================================== */

const useFilter = (list, favs, groups) => {
  const [query, setQuery] = useState('');
  const [chip, setChip] = useState('all');

  const chips = useMemo(() => {
    const out = [
      { key: 'all', label: 'All', count: list.length },
      { key: 'fav', label: 'Favorites', count: list.filter((c) => favs.has(c.id)).length },
    ];
    groups.forEach((g) => {
      const n = list.filter(g.test).length;
      if (n) out.push({ key: g.key, label: g.label, count: n });
    });
    const langCount = {};
    list.forEach((c) => c.langs.forEach((l) => { if (l !== 'ind') langCount[l] = (langCount[l] || 0) + 1; }));
    Object.entries(langCount)
      .sort((x, y) => y[1] - x[1])
      .forEach(([l, n]) => out.push({ key: `lang:${l}`, label: LANG_LABELS[l] || l, count: n }));
    return out;
  }, [list, favs, groups]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return list.filter((c) => {
      if (q && !c.name.toLowerCase().includes(q)) return false;
      if (chip === 'all') return true;
      if (chip === 'fav') return favs.has(c.id);
      if (chip.startsWith('lang:')) return c.langs.includes(chip.slice(5));
      const g = groups.find((x) => x.key === chip);
      return g ? g.test(c) : true;
    });
  }, [list, query, chip, favs, groups]);

  return { query, setQuery, chip, setChip, chips, items };
};

const FilterBar = ({ f, placeholder }) => (
  <Filters>
    <SearchBox>
      <FaSearch aria-hidden />
      <input
        type="search"
        value={f.query}
        onChange={(e) => f.setQuery(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
      />
      {f.query && (
        <button type="button" onClick={() => f.setQuery('')} aria-label="Clear search"><FaTimes /></button>
      )}
    </SearchBox>
    <Chips role="tablist">
      {f.chips.map((c) => (
        <Chip
          key={c.key}
          type="button"
          role="tab"
          aria-selected={f.chip === c.key}
          $active={f.chip === c.key}
          onClick={() => f.setChip(c.key)}
        >
          {c.key === 'fav' && <FaHeart aria-hidden />}
          {c.label}
          <small>{c.count}</small>
        </Chip>
      ))}
    </Chips>
  </Filters>
);

const MetaChips = ({ channel }) => (
  <Metas>
    <Meta>{channel.type === 'youtube' ? 'YouTube' : channel.type === 'hls' ? 'HLS' : 'Stream'}</Meta>
    {channel.langs.map((l) => <Meta key={l}>{LANG_LABELS[l] || l}</Meta>)}
    {channel.geo && <Meta $warn title="The broadcaster limits this stream to viewers in Indonesia">ID only</Meta>}
  </Metas>
);

const Credits = () => (
  <CreditNote>
    <summary>Logos and streams</summary>
    <p>
      Station logos are trademarks of their owners and are shown only to identify each station.
      Streams come straight from the broadcasters&apos; own servers or their official YouTube channels;
      this page does not host or relay any of them.
    </p>
    <p>
      Logos under CC BY-SA 4.0 via Wikimedia Commons: Kompas TV (Kompas Gramedia), Metro TV (Discovery, Inc.),
      U Channel (Daniel Manathan), Caruban TV, Garuda TV, Indonesiana.TV, PKTV, SMTV, Stara TV and KLCBS.
      Radio Rodja logo under GFDL via Wikipedia. Full source list: <code>public/media/CREDITS.md</code>.
    </p>
  </CreditNote>
);

const EmptyList = ({ f }) => (
  <Empty>
    No match{f.query ? ` for “${f.query}”` : ''}.
    {f.chip === 'fav' && ' Tap the heart on a station to add it here.'}
  </Empty>
);

/* ================================================================== */
/* HLS attach helper (native first: needs no CORS)                     */
/* ================================================================== */

const attachHls = async (media, url, onFatal) => {
  if (media.canPlayType('application/vnd.apple.mpegurl')) {
    media.src = url;
    return null;
  }
  const { default: Hls } = await import('hls.js');
  if (!Hls.isSupported()) { onFatal(); return null; }
  const hls = new Hls({ enableWorker: true, backBufferLength: 30, manifestLoadingMaxRetry: 2 });
  hls.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal) onFatal(); });
  hls.loadSource(url);
  hls.attachMedia(media);
  return hls;
};

const STALL_MS = 20000;

/* A stream can report "playing" and then sit on frame 0 forever, so trust the
   clock, not the events: progress means currentTime moved. Time spent paused
   after play() was requested (autoplay blocked, user pause) does not count. */
const watchProgress = (media, { requested, onProgress, onStall }) => {
  let last = media.currentTime;
  let since = Date.now();
  const id = setInterval(() => {
    if (requested() && media.paused) { since = Date.now(); return; }
    if (media.currentTime !== last) {
      last = media.currentTime;
      since = Date.now();
      onProgress();
    } else if (Date.now() - since > STALL_MS) {
      onStall();
    }
  }, 1000);
  return () => clearInterval(id);
};

/* ================================================================== */
/* TV                                                                  */
/* ================================================================== */

const TV_GROUPS = [
  { key: 'tvri', label: 'TVRI', test: (c) => /^TVRI\b/.test(c.name) },
  { key: 'stara', label: 'Stara TV', test: (c) => /^Stara TV\b/.test(c.name) },
  { key: 'yt', label: 'YouTube', test: (c) => c.type === 'youtube' },
];

const TvScreen = ({ channel, onNext }) => {
  const videoRef = useRef(null);
  const [srcIdx, setSrcIdx] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('idle');

  useEffect(() => {
    const video = videoRef.current;
    if (!channel || channel.type === 'youtube' || !video) return undefined;
    let cancelled = false;
    let hls = null;
    const url = channel.sources[srcIdx];
    setStatus('loading');

    const fail = () => {
      if (cancelled) return;
      cancelled = true;
      if (srcIdx < channel.sources.length - 1) setSrcIdx((i) => i + 1);
      else setStatus('error');
    };
    let requested = false;
    const stopWatch = watchProgress(video, {
      requested: () => requested,
      onProgress: () => { if (!cancelled) setStatus('playing'); },
      onStall: fail,
    });
    const onWaiting = () => setStatus((s) => (s === 'playing' ? 'buffering' : s));
    const onError = () => fail();
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('error', onError);

    attachHls(video, url, fail).then((h) => {
      hls = h;
      if (cancelled) { if (h) h.destroy(); return; }
      requested = true;
      video.play().catch((err) => {
        if (!cancelled && err && err.name === 'NotAllowedError') setStatus('blocked');
      });
    });

    return () => {
      cancelled = true;
      stopWatch();
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('error', onError);
      if (hls) hls.destroy();
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [channel, srcIdx, attempt]);

  if (!channel) {
    return (
      <Screen>
        <Idle>
          <FaTv aria-hidden />
          <b>Pick a channel</b>
          <span>Public live streams from Indonesian broadcasters.</span>
        </Idle>
      </Screen>
    );
  }

  if (channel.type === 'youtube') {
    return (
      <Screen>
        <iframe
          key={channel.id}
          src={`${channel.sources[0]}?autoplay=1&rel=0&playsinline=1`}
          title={channel.name}
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </Screen>
    );
  }

  return (
    <Screen>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption -- live broadcast, no caption track available */}
      <video ref={videoRef} controls playsInline aria-label={`${channel.name} live`} />
      {(status === 'loading' || status === 'buffering') && (
        <Overlay $soft>
          <Spinner aria-hidden />
          <span>{status === 'loading' ? `Connecting to ${channel.name}…` : 'Buffering…'}</span>
        </Overlay>
      )}
      {status === 'blocked' && (
        <Overlay>
          <BigPlay type="button" onClick={() => videoRef.current && videoRef.current.play()} aria-label="Play">
            <FaPlay />
          </BigPlay>
        </Overlay>
      )}
      {status === 'error' && (
        <Overlay>
          <b>This stream isn&apos;t responding</b>
          <span>
            {channel.geo
              ? 'The broadcaster limits it to viewers in Indonesia, or it is offline right now.'
              : 'The broadcaster may be offline, or it blocks playback on other sites.'}
          </span>
          <OverlayActions>
            <SmallBtn type="button" onClick={() => { setSrcIdx(0); setAttempt((a) => a + 1); }}><FaRedo /> Retry</SmallBtn>
            <SmallBtn type="button" onClick={onNext}><FaStepForward /> Next channel</SmallBtn>
            <SmallBtn as="a" href={channel.sources[srcIdx]} target="_blank" rel="noopener noreferrer">
              <FaExternalLinkAlt /> Open stream
            </SmallBtn>
          </OverlayActions>
        </Overlay>
      )}
    </Screen>
  );
};

export const LiveTV = ({ channels }) => {
  const [favs, toggleFav] = useFavorites('tv');
  const f = useFilter(channels, favs, TV_GROUPS);
  const [current, setCurrent] = useState(null);
  const playerRef = useRef(null);

  // stacked layout: the list sits under the player, so bring the player back into view
  const pick = useCallback((c) => {
    setCurrent(c);
    const el = playerRef.current;
    if (el && window.matchMedia('(max-width: 1100px)').matches) {
      window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 76, behavior: 'smooth' });
    }
  }, []);

  const step = useCallback((dir) => {
    const list = f.items.length ? f.items : channels;
    const i = current ? list.findIndex((c) => c.id === current.id) : -1;
    setCurrent(list[(i + dir + list.length) % list.length]);
  }, [f.items, channels, current]);

  return (
    <TvLayout>
      <div ref={playerRef}>
        <TvScreen key={current ? current.id : 'idle'} channel={current} onNext={() => step(1)} />
        <NowBar>
          {current ? (
            <>
              <Logo channel={current} size="sm" />
              <NowText>
                <NowLabel><Dot $live /> Now playing</NowLabel>
                <NowName>{current.name}</NowName>
                <MetaChips channel={current} />
              </NowText>
              <NowActions>
                <IconBtn type="button" onClick={() => step(-1)} aria-label="Previous channel"><FaStepBackward /></IconBtn>
                <IconBtn type="button" onClick={() => step(1)} aria-label="Next channel"><FaStepForward /></IconBtn>
                <IconBtn
                  type="button"
                  onClick={() => toggleFav(current.id)}
                  aria-label={favs.has(current.id) ? 'Remove from favorites' : 'Add to favorites'}
                  $on={favs.has(current.id)}
                >
                  {favs.has(current.id) ? <FaHeart /> : <FaRegHeart />}
                </IconBtn>
              </NowActions>
            </>
          ) : (
            <NowHint>{channels.length} channels · {channels.filter((c) => c.logo).length} with logos · tap one to start</NowHint>
          )}
        </NowBar>
        <Credits />
      </div>

      <ListPanel>
        <FilterBar f={f} placeholder="Search channels" />
        <ListScroll>
          {f.items.length === 0 && <EmptyList f={f} />}
          {f.items.map((c) => {
            const active = current && current.id === c.id;
            return (
              <Row key={c.id} $active={active}>
                <RowMain type="button" onClick={() => pick(c)} aria-current={active ? 'true' : undefined}>
                  <Logo channel={c} size="sm" />
                  <RowText>
                    <b>{c.name}</b>
                    <span>
                      {c.type === 'youtube' ? 'YouTube' : 'Live'}
                      {c.langs.filter((l) => l !== 'ind').map((l) => ` · ${LANG_LABELS[l] || l}`)}
                      {c.geo ? ' · ID only' : ''}
                    </span>
                  </RowText>
                  {active && <Bars $small aria-hidden><i /><i /><i /></Bars>}
                </RowMain>
                <FavBtn
                  type="button"
                  onClick={() => toggleFav(c.id)}
                  $on={favs.has(c.id)}
                  aria-label={favs.has(c.id) ? `Remove ${c.name} from favorites` : `Add ${c.name} to favorites`}
                >
                  {favs.has(c.id) ? <FaHeart /> : <FaRegHeart />}
                </FavBtn>
              </Row>
            );
          })}
        </ListScroll>
      </ListPanel>
    </TvLayout>
  );
};

/* ================================================================== */
/* Radio                                                               */
/* ================================================================== */

const RADIO_GROUPS = [
  { key: 'rri', label: 'RRI', test: (c) => /^(RRI|Voice of Indonesia)\b/.test(c.name) },
];

const absolute = (u) => (u ? new URL(u, window.location.href).href : u);

export const LiveRadio = ({ stations }) => {
  const [favs, toggleFav] = useFavorites('radio');
  const f = useFilter(stations, favs, RADIO_GROUPS);
  const audioRef = useRef(null);
  const [current, setCurrent] = useState(null);
  const [srcIdx, setSrcIdx] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('idle'); // idle | loading | playing | paused | error
  const [volume, setVolume] = useStoredState('live-radio-volume', 0.8);
  const [muted, setMuted] = useState(false);

  const tune = useCallback((station) => {
    setCurrent(station);
    setSrcIdx(0);
    setAttempt((a) => a + 1);
  }, []);

  const step = useCallback((dir) => {
    const list = f.items.length ? f.items : stations;
    const i = current ? list.findIndex((c) => c.id === current.id) : -1;
    tune(list[(i + dir + list.length) % list.length]);
  }, [f.items, stations, current, tune]);

  // connect whenever the station, the fallback source or a retry changes
  useEffect(() => {
    const audio = audioRef.current;
    if (!current || !audio || attempt === 0) return undefined;
    let cancelled = false;
    let hls = null;
    const url = current.sources[srcIdx];
    setStatus('loading');

    const fail = () => {
      if (cancelled) return;
      cancelled = true;
      if (srcIdx < current.sources.length - 1) setSrcIdx((i) => i + 1);
      else setStatus('error');
    };
    let requested = false;
    const stopWatch = watchProgress(audio, {
      requested: () => requested,
      onProgress: () => { if (!cancelled) setStatus('playing'); },
      onStall: fail,
    });
    const onError = () => fail();
    audio.addEventListener('error', onError);

    const start = async () => {
      if (current.type === 'hls') hls = await attachHls(audio, url, fail);
      else audio.src = url;
      if (cancelled) { if (hls) hls.destroy(); return; }
      requested = true;
      audio.play().catch((err) => {
        if (!cancelled && err && err.name === 'NotAllowedError') setStatus('paused');
      });
    };
    start();

    return () => {
      cancelled = true;
      stopWatch();
      audio.removeEventListener('error', onError);
      if (hls) hls.destroy();
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    };
  }, [current, srcIdx, attempt]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume;
      audioRef.current.muted = muted;
    }
  }, [volume, muted]);

  // live streams: pausing drops the connection, playing reconnects to the live edge
  const toggle = useCallback(() => {
    if (!current) { tune(f.items[0] || stations[0]); return; }
    if (status === 'playing' || status === 'loading') {
      setAttempt(0);
      const a = audioRef.current;
      if (a) { a.pause(); a.removeAttribute('src'); a.load(); }
      setStatus('paused');
    } else {
      setSrcIdx(0);
      setAttempt((n) => n + 1);
    }
  }, [current, status, tune, f.items, stations]);

  // lock-screen / media keys
  useEffect(() => {
    const ms = navigator.mediaSession;
    if (!ms || !current) return undefined;
    try {
      ms.metadata = new window.MediaMetadata({
        title: current.name,
        artist: 'Live radio',
        artwork: current.logo ? [{ src: absolute(current.logo), sizes: '144x72' }] : [],
      });
      ms.setActionHandler('play', toggle);
      ms.setActionHandler('pause', toggle);
      ms.setActionHandler('nexttrack', () => step(1));
      ms.setActionHandler('previoustrack', () => step(-1));
    } catch { /* unsupported action */ }
    return () => {
      ['play', 'pause', 'nexttrack', 'previoustrack'].forEach((a) => {
        try { ms.setActionHandler(a, null); } catch { /* ignore */ }
      });
    };
  }, [current, toggle, step]);

  const playing = status === 'playing';
  const statusText = {
    idle: 'Pick a station',
    loading: 'Connecting…',
    playing: 'On air',
    paused: 'Paused',
    error: current && current.geo ? 'Not available outside Indonesia, or off air' : 'Off air or unreachable right now',
  }[status];

  return (
    <>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption -- live radio */}
      <audio ref={audioRef} preload="none" />

      <Deck $playing={playing}>
        {current ? <Logo channel={current} size="lg" /> : (
          <Plate $size="lg" $mono style={{ background: 'var(--gradient-primary)' }} aria-hidden>
            <FaBroadcastTower />
          </Plate>
        )}

        <DeckInfo>
          <NowLabel>
            <Dot $live={playing} $error={status === 'error'} />
            {statusText}
          </NowLabel>
          <DeckName>{current ? current.name : `${stations.length} stations`}</DeckName>
          {current ? <MetaChips channel={current} /> : (
            <NowHint>Indonesian radio, live. {stations.filter((s) => s.logo).length} stations show their own logo.</NowHint>
          )}
          {status === 'error' && current && (
            <OverlayActions $left>
              <SmallBtn type="button" onClick={() => { setSrcIdx(0); setAttempt((a) => a + 1); }}><FaRedo /> Retry</SmallBtn>
              <SmallBtn as="a" href={current.sources[srcIdx]} target="_blank" rel="noopener noreferrer">
                <FaExternalLinkAlt /> Open stream
              </SmallBtn>
            </OverlayActions>
          )}
        </DeckInfo>

        <Bars $on={playing} aria-hidden><i /><i /><i /><i /><i /><i /><i /></Bars>

        <DeckControls>
          <IconBtn type="button" onClick={() => step(-1)} aria-label="Previous station"><FaStepBackward /></IconBtn>
          <PlayBtn type="button" onClick={toggle} aria-label={playing || status === 'loading' ? 'Pause' : 'Play'}>
            {status === 'loading' ? <Spinner $onAccent aria-hidden /> : playing ? <FaPause /> : <FaPlay />}
          </PlayBtn>
          <IconBtn type="button" onClick={() => step(1)} aria-label="Next station"><FaStepForward /></IconBtn>
          {current && (
            <IconBtn
              type="button"
              onClick={() => toggleFav(current.id)}
              $on={favs.has(current.id)}
              aria-label={favs.has(current.id) ? 'Remove from favorites' : 'Add to favorites'}
            >
              {favs.has(current.id) ? <FaHeart /> : <FaRegHeart />}
            </IconBtn>
          )}
          <Volume>
            <IconBtn type="button" onClick={() => setMuted((m) => !m)} aria-label={muted ? 'Unmute' : 'Mute'}>
              {muted || volume === 0 ? <FaVolumeMute /> : <FaVolumeUp />}
            </IconBtn>
            <input
              type="range" min="0" max="1" step="0.01"
              value={muted ? 0 : volume}
              onChange={(e) => { setVolume(Number(e.target.value)); setMuted(false); }}
              aria-label="Volume"
            />
          </Volume>
        </DeckControls>
      </Deck>

      <FilterBar f={f} placeholder="Search stations" />

      {f.items.length === 0 && <EmptyList f={f} />}
      <Grid>
        {f.items.map((s) => {
          const active = current && current.id === s.id;
          return (
            <Card key={s.id} $active={active}>
              <CardMain type="button" onClick={() => tune(s)} aria-current={active ? 'true' : undefined}>
                <Logo channel={s} size="card" />
                <CardName>{s.name}</CardName>
                <CardMeta>
                  {active && playing ? <Bars $small $on aria-hidden><i /><i /><i /></Bars> : null}
                  {active ? statusText : s.langs.filter((l) => l !== 'ind').map((l) => LANG_LABELS[l] || l).join(' · ') || 'Live'}
                </CardMeta>
              </CardMain>
              <FavBtn
                type="button"
                $corner
                onClick={() => toggleFav(s.id)}
                $on={favs.has(s.id)}
                aria-label={favs.has(s.id) ? `Remove ${s.name} from favorites` : `Add ${s.name} to favorites`}
              >
                {favs.has(s.id) ? <FaHeart /> : <FaRegHeart />}
              </FavBtn>
            </Card>
          );
        })}
      </Grid>

      <Credits />
    </>
  );
};

/* ================================================================== */
/* styles                                                              */
/* ================================================================== */

const PLATE = {
  sm: css`width: 64px; height: 36px; border-radius: 8px; padding: 4px 6px; span { font-size: 12px; }`,
  md: css`width: 96px; height: 52px; border-radius: 10px; padding: 6px 8px; span { font-size: 15px; }`,
  lg: css`
    width: 168px; height: 96px; border-radius: 16px; padding: 12px 16px; span, svg { font-size: 30px; }
    @media (max-width: 640px) { width: 120px; height: 68px; border-radius: 12px; span, svg { font-size: 22px; } }
  `,
  card: css`width: 100%; aspect-ratio: 2 / 1; border-radius: 12px; padding: 10px 14px; span { font-size: 22px; }`,
};

const Plate = styled.div`
  flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  overflow: hidden;
  background: ${({ $dark }) => ($dark ? '#0f172a' : '#fff')};
  border: 1px solid ${({ $mono }) => ($mono ? 'transparent' : 'rgba(15, 23, 42, 0.08)')};
  ${({ $size }) => PLATE[$size] || PLATE.md}
  img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
  span, svg { color: #fff; font-family: var(--font-display); font-weight: 700; letter-spacing: 0.02em; }
`;

const Filters = styled.div`
  display: flex; flex-direction: column; gap: 10px;
  margin: 0 0 14px;
`;

const SearchBox = styled.label`
  display: flex; align-items: center; gap: 10px;
  padding: 0 12px;
  height: 42px;
  border-radius: 12px;
  background: var(--card-bg-solid);
  border: 1px solid var(--glass-border-strong);
  color: var(--text-muted);
  transition: border-color 0.2s;
  &:focus-within { border-color: var(--accent-1); }
  input {
    flex: 1; min-width: 0; height: 100%;
    border: 0; outline: 0; background: transparent;
    color: var(--text-color); font: inherit; font-size: 14px;
  }
  input::-webkit-search-cancel-button { display: none; }
  button { border: 0; background: none; color: inherit; cursor: pointer; display: flex; padding: 4px; }
`;

const Chips = styled.div`
  display: flex; flex-wrap: wrap; gap: 6px;
`;

const Chip = styled.button`
  display: inline-flex; align-items: center; gap: 6px;
  padding: 6px 11px;
  border-radius: 999px;
  font: inherit; font-size: 12.5px; font-weight: 500;
  cursor: pointer;
  border: 1px solid ${({ $active }) => ($active ? 'var(--accent-1)' : 'var(--glass-border-strong)')};
  background: ${({ $active }) => ($active ? 'var(--button-background-color)' : 'transparent')};
  color: ${({ $active }) => ($active ? 'var(--tittle-color)' : 'var(--text-color)')};
  transition: border-color 0.15s, color 0.15s;
  svg { font-size: 10px; color: #e8789b; }
  small { font-family: var(--font-mono); font-size: 10.5px; color: var(--text-muted); }
  &:hover { border-color: var(--accent-1); }
`;

const Metas = styled.div`display: flex; flex-wrap: wrap; gap: 6px;`;
const Meta = styled.span`
  font-family: var(--font-mono);
  font-size: 10.5px; letter-spacing: 0.04em; text-transform: uppercase;
  padding: 3px 7px; border-radius: 6px;
  color: ${({ $warn }) => ($warn ? '#f59e0b' : 'var(--text-muted)')};
  border: 1px solid ${({ $warn }) => ($warn ? 'rgba(245, 158, 11, 0.4)' : 'var(--glass-border-strong)')};
`;

const CreditNote = styled.details`
  margin-top: 18px;
  font-size: 12.5px; line-height: 1.6;
  color: var(--text-muted);
  summary {
    cursor: pointer; width: fit-content;
    font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase;
  }
  p { margin: 8px 0 0; max-width: 820px; }
  code { font-family: var(--font-mono); font-size: 11.5px; }
`;

const Empty = styled.div`
  padding: 28px 12px; text-align: center;
  color: var(--text-muted); font-size: 13.5px;
`;

/* ---- TV ---- */

const TvLayout = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) 360px;
  gap: 20px;
  align-items: start;
  @media (max-width: 1100px) { grid-template-columns: minmax(0, 1fr); }
`;

const Screen = styled.div`
  position: relative;
  aspect-ratio: 16 / 9;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: #05070d;
  border: 1px solid var(--glass-border);
  video, iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: #000; }
`;

const Idle = styled.div`
  position: absolute; inset: 0;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
  color: #94a3b8; text-align: center; padding: 20px;
  background: radial-gradient(ellipse at center, rgba(92, 200, 214, 0.12), transparent 65%);
  svg { font-size: 40px; color: #5cc8d6; margin-bottom: 6px; }
  b { color: #e2e8f0; font-family: var(--font-display); font-size: 18px; }
  span { font-size: 13px; }
`;

const Overlay = styled.div`
  position: absolute; inset: 0;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
  padding: 20px; text-align: center;
  color: #cbd5e1; font-size: 13px;
  background: ${({ $soft }) => ($soft ? 'rgba(5, 7, 13, 0.45)' : 'rgba(5, 7, 13, 0.82)')};
  pointer-events: ${({ $soft }) => ($soft ? 'none' : 'auto')};
  b { color: #f1f5f9; font-family: var(--font-display); font-size: 17px; }
  span { max-width: 420px; }
`;

const OverlayActions = styled.div`
  display: flex; flex-wrap: wrap; gap: 8px;
  justify-content: ${({ $left }) => ($left ? 'flex-start' : 'center')};
  margin-top: ${({ $left }) => ($left ? '10px' : '8px')};
`;

const SmallBtn = styled.button`
  display: inline-flex; align-items: center; gap: 7px;
  padding: 8px 13px; border-radius: 10px;
  font: inherit; font-size: 12.5px; font-weight: 600;
  cursor: pointer; text-decoration: none;
  color: var(--text-color);
  background: var(--card-bg-solid);
  border: 1px solid var(--glass-border-strong);
  svg { font-size: 11px; }
  &:hover { border-color: var(--accent-1); color: var(--tittle-color); }
`;

const spin = keyframes`to { transform: rotate(360deg); }`;
const Spinner = styled.i`
  display: inline-block;
  width: ${({ $onAccent }) => ($onAccent ? '18px' : '28px')};
  height: ${({ $onAccent }) => ($onAccent ? '18px' : '28px')};
  border-radius: 50%;
  border: 2.5px solid ${({ $onAccent }) => ($onAccent ? 'rgba(255,255,255,0.35)' : 'rgba(92, 200, 214, 0.25)')};
  border-top-color: ${({ $onAccent }) => ($onAccent ? '#fff' : '#5cc8d6')};
  animation: ${spin} 0.8s linear infinite;
`;

const BigPlay = styled.button`
  width: 72px; height: 72px; border-radius: 50%;
  border: 0; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  background: var(--gradient-primary); color: #fff; font-size: 24px;
  box-shadow: 0 0 30px rgba(92, 200, 214, 0.45);
  svg { margin-left: 4px; }
`;

const NowBar = styled.div`
  display: flex; align-items: center; gap: 14px;
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--card-bg-color);
  border: 1px solid var(--glass-border);
  min-height: 68px;
  @media (max-width: 560px) { flex-wrap: wrap; }
`;

const NowText = styled.div`
  flex: 1; min-width: 0;
  display: flex; flex-direction: column; gap: 4px;
`;

const NowLabel = styled.div`
  display: flex; align-items: center; gap: 7px;
  font-family: var(--font-mono); font-size: 10.5px; letter-spacing: 0.1em; text-transform: uppercase;
  color: var(--text-muted);
`;

const pulse = keyframes`0%,100% { opacity: 1; } 50% { opacity: 0.35; }`;
const Dot = styled.i`
  width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0;
  background: ${({ $live, $error }) => ($error ? '#f87171' : $live ? '#ef4444' : 'var(--text-muted)')};
  ${({ $live }) => $live && css`
    box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.18);
    animation: ${pulse} 1.6s ease-in-out infinite;
  `}
  @media (prefers-reduced-motion: reduce) { animation: none; }
`;

const NowName = styled.div`
  font-family: var(--font-display); font-weight: 700; font-size: 17px;
  color: var(--text-color);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
`;

const NowHint = styled.div`font-size: 13px; color: var(--text-muted);`;

const NowActions = styled.div`display: flex; gap: 6px; flex-shrink: 0;`;

const IconBtn = styled.button`
  width: 38px; height: 38px; border-radius: 10px;
  display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; font-size: 14px;
  color: ${({ $on }) => ($on ? '#e8789b' : 'var(--text-color)')};
  background: var(--card-bg-solid);
  border: 1px solid var(--glass-border-strong);
  transition: border-color 0.15s, color 0.15s;
  &:hover { border-color: var(--accent-1); color: ${({ $on }) => ($on ? '#e8789b' : 'var(--tittle-color)')}; }
`;

const ListPanel = styled.div`
  padding: 14px;
  border-radius: var(--radius-md);
  background: var(--card-bg-color);
  border: 1px solid var(--glass-border);
  position: sticky; top: 86px;
  display: flex; flex-direction: column;
  max-height: calc(100vh - 106px);
  @media (max-width: 1100px) { position: static; max-height: none; }
`;

const ListScroll = styled.div`
  overflow-y: auto;
  margin: 0 -6px;
  padding: 0 6px;
  min-height: 0;
  @media (max-width: 1100px) { max-height: 560px; }
`;

const Row = styled.div`
  position: relative;
  display: flex; align-items: center;
  border-radius: 12px;
  background: ${({ $active }) => ($active ? 'var(--button-background-color)' : 'transparent')};
  outline: 1px solid ${({ $active }) => ($active ? 'var(--accent-1)' : 'transparent')};
  &:hover { background: var(--button-background-color); }
`;

const RowMain = styled.button`
  flex: 1; min-width: 0;
  display: flex; align-items: center; gap: 12px;
  padding: 7px 8px;
  border: 0; background: none; cursor: pointer; text-align: left;
  font: inherit; color: var(--text-color);
`;

const RowText = styled.span`
  flex: 1; min-width: 0;
  display: flex; flex-direction: column; gap: 2px;
  b { font-size: 13.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  span { font-size: 11.5px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
`;

const FavBtn = styled.button`
  flex-shrink: 0;
  width: 32px; height: 32px; margin-right: 4px;
  display: inline-flex; align-items: center; justify-content: center;
  border: 0; border-radius: 8px; cursor: pointer;
  background: transparent; font-size: 13px;
  color: ${({ $on }) => ($on ? '#e8789b' : 'var(--text-muted)')};
  opacity: ${({ $on }) => ($on ? 1 : 0.55)};
  transition: opacity 0.15s, color 0.15s;
  &:hover, &:focus-visible { opacity: 1; color: #e8789b; }
  ${({ $corner }) => $corner && css`
    position: absolute; top: 8px; right: 8px; margin: 0;
    background: rgba(15, 23, 42, 0.55); color: ${({ $on }) => ($on ? '#e8789b' : '#fff')};
    backdrop-filter: blur(6px);
    opacity: ${({ $on }) => ($on ? 1 : 0)};
  `}
`;

/* ---- Radio ---- */

const eq = keyframes`
  0%, 100% { transform: scaleY(0.25); }
  50% { transform: scaleY(1); }
`;
const Bars = styled.span`
  display: inline-flex; align-items: flex-end; gap: ${({ $small }) => ($small ? '2px' : '4px')};
  height: ${({ $small }) => ($small ? '12px' : '46px')};
  flex-shrink: 0;
  i {
    display: block;
    width: ${({ $small }) => ($small ? '3px' : '5px')};
    height: 100%;
    border-radius: 2px;
    background: var(--gradient-primary);
    transform-origin: bottom;
    transform: scaleY(0.2);
    opacity: ${({ $on, $small }) => ($on || $small ? 1 : 0.35)};
    ${({ $on, $small }) => ($on || $small) && css`animation: ${eq} 0.9s ease-in-out infinite;`}
  }
  i:nth-child(2) { animation-delay: -0.45s; animation-duration: 0.7s; }
  i:nth-child(3) { animation-delay: -0.2s; animation-duration: 1.1s; }
  i:nth-child(4) { animation-delay: -0.6s; animation-duration: 0.8s; }
  i:nth-child(5) { animation-delay: -0.1s; animation-duration: 1s; }
  i:nth-child(6) { animation-delay: -0.35s; animation-duration: 0.75s; }
  i:nth-child(7) { animation-delay: -0.5s; animation-duration: 0.95s; }
  @media (prefers-reduced-motion: reduce) { i { animation: none; transform: scaleY(0.6); } }
  @media (max-width: 760px) { ${({ $small }) => !$small && css`display: none;`} }
`;

const Deck = styled.div`
  display: flex; align-items: center; gap: 22px;
  padding: 20px 22px;
  margin-bottom: 18px;
  border-radius: var(--radius-md);
  background: var(--card-bg-color);
  border: 1px solid ${({ $playing }) => ($playing ? 'var(--accent-1)' : 'var(--glass-border)')};
  box-shadow: ${({ $playing }) => ($playing ? '0 0 32px var(--accent-glow)' : 'none')};
  transition: border-color 0.3s, box-shadow 0.3s;
  @media (max-width: 900px) { flex-wrap: wrap; gap: 16px; padding: 16px; }
`;

const DeckInfo = styled.div`
  flex: 1; min-width: 200px;
  display: flex; flex-direction: column; gap: 6px;
`;

const DeckName = styled.div`
  font-family: var(--font-display); font-weight: 700;
  font-size: clamp(20px, 2.4vw, 28px); line-height: 1.15;
  color: var(--text-color);
`;

const DeckControls = styled.div`
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  @media (max-width: 900px) { width: 100%; }
`;

const PlayBtn = styled.button`
  width: 54px; height: 54px; border-radius: 50%;
  border: 0; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--gradient-primary); color: #fff; font-size: 18px;
  box-shadow: var(--shadow-neon);
  transition: transform 0.15s;
  &:hover { transform: scale(1.05); }
`;

const Volume = styled.div`
  display: flex; align-items: center; gap: 8px;
  input {
    width: 110px;
    accent-color: var(--accent-1);
  }
`;

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(158px, 1fr));
  gap: 12px;
  @media (max-width: 480px) { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
`;

const Card = styled.div`
  position: relative;
  border-radius: var(--radius-md);
  background: var(--card-bg-color);
  border: 1px solid ${({ $active }) => ($active ? 'var(--accent-1)' : 'var(--glass-border)')};
  box-shadow: ${({ $active }) => ($active ? '0 0 20px var(--accent-glow)' : 'none')};
  transition: border-color 0.2s, transform 0.2s;
  &:hover { border-color: var(--accent-1); transform: translateY(-2px); }
  &:hover ${FavBtn}, &:focus-within ${FavBtn} { opacity: 1; }
  @media (hover: none) { ${FavBtn} { opacity: 1; } }
`;

const CardMain = styled.button`
  width: 100%;
  display: flex; flex-direction: column; gap: 8px;
  padding: 10px;
  border: 0; background: none; cursor: pointer; text-align: left;
  font: inherit; color: var(--text-color);
`;

const CardName = styled.span`
  font-size: 13px; font-weight: 600; line-height: 1.3;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  min-height: 2.6em;
`;

const CardMeta = styled.span`
  display: flex; align-items: center; gap: 6px;
  font-size: 11px; color: var(--text-muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
`;
