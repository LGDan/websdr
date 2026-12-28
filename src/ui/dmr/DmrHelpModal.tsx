import React, { useEffect, useMemo, useState } from 'react';

interface DmrHelpModalProps {
  open: boolean;
  onClose: () => void;
}

type HelpTab = 'how' | 'interface' | 'glossary';

interface GlossaryItem {
  term: string;
  full: string;
  desc: string;
  category: 'Core RF' | 'Calls & IDs' | 'Tier III Trunking' | 'Data & Audio';
}

const GLOSSARY: readonly GlossaryItem[] = [
  {
    term: 'DMR',
    full: 'Digital Mobile Radio',
    desc: 'ETSI TS 102 361 open digital two-way radio standard used by commercial fleets, venues, transport, and amateur radio networks.',
    category: 'Core RF',
  },
  {
    term: '4-FSK',
    full: '4-Level Frequency Shift Keying',
    desc: 'Modulation carrying 2 bits (1 dibit) per symbol at 4,800 symbols/sec (9.6 kbps gross) inside a 12.5 kHz channel (~7.6 kHz wide on the waterfall).',
    category: 'Core RF',
  },
  {
    term: 'TDMA',
    full: 'Time Division Multiple Access',
    desc: 'Splits a single 12.5 kHz RF frequency into two alternating 30 ms timeslots (TS1 & TS2), carrying two completely independent calls on one channel.',
    category: 'Core RF',
  },
  {
    term: 'TS1 / TS2',
    full: 'Timeslot 1 / Timeslot 2',
    desc: 'The two 30 ms interleaved halves of every 60 ms DMR frame. Each timeslot can carry its own voice call, SMS, or trunking control channel.',
    category: 'Core RF',
  },
  {
    term: 'CC (Color Code)',
    full: 'Color Code (0–15)',
    desc: 'A 4-bit digital equivalent of analog CTCSS/PL tones used to separate nearby repeaters sharing the same frequency.',
    category: 'Core RF',
  },
  {
    term: 'CACH',
    full: 'Common Announcement Channel',
    desc: 'A 24-bit header transmitted by Base Stations between bursts that identifies whether the following burst belongs to TS1 or TS2.',
    category: 'Core RF',
  },
  {
    term: 'SNR',
    full: 'Signal-to-Noise Ratio (dB)',
    desc: 'Strength of the DMR carrier above the background noise floor. Values above +6 dB generally decode with zero bit errors.',
    category: 'Core RF',
  },
  {
    term: 'Radio ID',
    full: '24-bit Subscriber ID (Src)',
    desc: 'A static numeric ID programmed into each physical handset or dispatch console (1–16,776,415). It stays the same across calls and talkgroups.',
    category: 'Calls & IDs',
  },
  {
    term: 'TG',
    full: 'Talkgroup (Group Destination ID)',
    desc: 'A shared virtual channel (e.g. TG 91 Worldwide, or a fleet dispatch group). Multiple radios tune to a TG to hold a group conversation.',
    category: 'Calls & IDs',
  },
  {
    term: 'Priv',
    full: 'Private / Unit-to-Unit Call',
    desc: 'A direct one-to-one voice call addressed to a specific Radio ID rather than a shared Talkgroup.',
    category: 'Calls & IDs',
  },
  {
    term: 'TA',
    full: 'Talker Alias',
    desc: 'Optional over-the-air text name (like a callsign or unit name) embedded inside voice superframes by the transmitting radio.',
    category: 'Calls & IDs',
  },
  {
    term: 'CLEAR / ENC',
    full: 'Unencrypted vs. Encrypted (Privacy)',
    desc: 'CLEAR calls can be decoded to live speech. ENC (Privacy Indicator / PI Header set) calls are encrypted; metadata is logged, while audio stays muted.',
    category: 'Calls & IDs',
  },
  {
    term: 'TSCC / CC',
    full: 'Trunking System Control Channel',
    desc: 'On DMR Tier III networks, a dedicated continuously broadcasting control channel that coordinates radios and hands out channel grants.',
    category: 'Tier III Trunking',
  },
  {
    term: 'TCH',
    full: 'Traffic Channel',
    desc: 'An RF voice/data channel temporarily assigned by the Tier III Control Channel to carry a specific call, then freed when the call ends.',
    category: 'Tier III Trunking',
  },
  {
    term: 'LCN / LPCN',
    full: 'Logical (Physical) Channel Number',
    desc: 'A site-specific channel index (0–4094) broadcast in Tier III grants. Mapped to real RF frequency via the site LCN Map (Base MHz + Ref LCN + Step kHz), or carried directly when LPCN=4095.',
    category: 'Tier III Trunking',
  },
  {
    term: 'CSBK',
    full: 'Control Signalling Block',
    desc: 'Single-burst DMR control packet used for Tier III beacons (C_ALOHA, C_BCAST), channel grants (TV_GRANT, PV_GRANT), channel clears (P_CLEAR), and radio checks.',
    category: 'Tier III Trunking',
  },
  {
    term: 'MBC',
    full: 'Multi-Block Control PDU',
    desc: 'A two-burst Tier III control message used when a grant includes an explicit absolute RF frequency (MHz + 125 Hz step) instead of an LCN index.',
    category: 'Tier III Trunking',
  },
  {
    term: 'TV_GRANT / PV_GRANT',
    full: 'Talkgroup / Private Voice Grant',
    desc: 'Tier III CSBK command instructing radios to move to a specific LCN and Timeslot for an active group or private voice call.',
    category: 'Tier III Trunking',
  },
  {
    term: 'P_CLEAR / P_PROTECT',
    full: 'Channel Clear / Channel Protect',
    desc: 'Tier III signalling messages that release a traffic channel at call end (P_CLEAR) or hold/reserve a channel right as a call starts (P_PROTECT).',
    category: 'Tier III Trunking',
  },
  {
    term: 'SysCode / PAR',
    full: 'System Identity Code & Site Model',
    desc: '16-bit Tier III site identifier encoding Network Model (Tiny/Small/Large/Huge), Net ID, Site ID (e.g. L5-42), and Category A/B access permissions (PAR).',
    category: 'Tier III Trunking',
  },
  {
    term: 'AMBE+2',
    full: 'Advanced Multi-Band Excitation Vocoder',
    desc: 'The 2450 bps digital speech codec (3600 bps with Golay FEC) used by DMR. WebSDR synthesizes clear AMBE+2 speech directly in the browser.',
    category: 'Data & Audio',
  },
  {
    term: 'EMB / LC',
    full: 'Embedded Signalling & Link Control',
    desc: 'Signalling bits interleaved inside Voice bursts B–E that repeat Caller ID, Talkgroup, Talker Alias, and GPS mid-call so late tuners still get full metadata.',
    category: 'Data & Audio',
  },
  {
    term: 'SMS / LRRP / FLCO8',
    full: 'Short Data Messaging & GPS Telemetry',
    desc: 'DMR data payloads carrying text messages (SMS/TMS) or GPS coordinates (embedded FLCO 8 or Motorola LRRP), which automatically plot onto the Radar view.',
    category: 'Data & Audio',
  },
];

export const DmrHelpModal: React.FC<DmrHelpModalProps> = ({ open, onClose }) => {
  const [tab, setTab] = useState<HelpTab>('how');
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const filteredGlossary = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return GLOSSARY;
    return GLOSSARY.filter((g) =>
      `${g.term} ${g.full} ${g.desc} ${g.category}`.toLowerCase().includes(q),
    );
  }, [query]);

  if (!open) return null;

  return (
    <div
      className="kbd-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="DMR Studio Guide and Glossary"
      onClick={onClose}
    >
      <div className="kbd-modal dmr-help-modal" onClick={(e) => e.stopPropagation()}>
        <div className="kbd-modal-header">
          <div>
            <h2>DMR Studio Guide &amp; Reference</h2>
            <p className="dmr-help-subtitle">
              How Digital Mobile Radio works, how to operate DMR Studio, and every acronym decoded.
            </p>
          </div>
          <button
            type="button"
            className="btn-tiny"
            onClick={onClose}
            aria-label="Close DMR guide"
          >
            Esc ×
          </button>
        </div>

        <div className="dmr-help-tabs" role="tablist" aria-label="DMR guide topics">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'how'}
            className={`dmr-help-tab ${tab === 'how' ? 'active' : ''}`}
            onClick={() => setTab('how')}
          >
            How DMR Works
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'interface'}
            className={`dmr-help-tab ${tab === 'interface' ? 'active' : ''}`}
            onClick={() => setTab('interface')}
          >
            Using DMR Studio
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'glossary'}
            className={`dmr-help-tab ${tab === 'glossary' ? 'active' : ''}`}
            onClick={() => setTab('glossary')}
          >
            Acronyms ({GLOSSARY.length})
          </button>
        </div>

        <div className="dmr-help-body">
          {tab === 'how' && (
            <div className="dmr-help-sections">
              <section className="dmr-help-card">
                <h3>1. What is DMR?</h3>
                <p>
                  <strong>DMR (Digital Mobile Radio)</strong> is a digital two-way radio standard
                  (ETSI TS 102 361) transmitting voice and data at <strong>9.6 kbps</strong> using{' '}
                  <strong>4-FSK</strong> inside a narrow <strong>12.5 kHz</strong> channel. On the
                  waterfall, a DMR signal looks like a crisp ~7.6 kHz-wide column — either
                  continuous (a Base Station repeater) or pulsing in short bursts (handhelds /
                  mobiles).
                </p>
              </section>

              <section className="dmr-help-card">
                <h3>2. Two Calls on One Frequency (2-Slot TDMA)</h3>
                <p>
                  Every 60 ms DMR frame is split into two alternating <strong>30 ms timeslots</strong>{' '}
                  — <strong>TS1</strong> and <strong>TS2</strong>. A single repeater frequency can
                  carry two completely unrelated conversations at the exact same time, interleaved
                  like a zipper. Voice is compressed with the <strong>AMBE+2</strong> codec (3 × 20 ms
                  speech frames inside each burst).
                </p>
              </section>

              <section className="dmr-help-card">
                <h3>3. Tier II (Conventional) vs. Tier III (Trunked)</h3>
                <div className="dmr-help-compare">
                  <div className="dmr-help-compare-col">
                    <span className="dmr-mode-pill">DMR TIER II</span>
                    <ul>
                      <li>Fixed repeater or simplex frequency.</li>
                      <li>Radios transmit directly on TS1 or TS2 of that channel.</li>
                      <li>
                        Used widely by Amateur Radio (BrandMeister), local venues, and small fleets.
                      </li>
                    </ul>
                  </div>
                  <div className="dmr-help-compare-col">
                    <span className="dmr-mode-pill tier3">DMR TIER III</span>
                    <ul>
                      <li>
                        Multi-channel <strong>trunked network</strong> with a dedicated{' '}
                        <strong>Control Channel (TSCC)</strong>.
                      </li>
                      <li>
                        When someone keys up, the TSCC broadcasts a{' '}
                        <strong>Grant (TV_GRANT / PV_GRANT)</strong> assigning an LCN &amp; timeslot
                        on a separate <strong>Traffic Channel (TCH)</strong>.
                      </li>
                      <li>
                        WebSDR keeps your Main VFO locked on the Control Channel and opens up to{' '}
                        <strong>6 parallel traffic taps</strong> inside your SDR bandwidth at once.
                      </li>
                    </ul>
                  </div>
                </div>
              </section>

              <section className="dmr-help-card">
                <h3>4. Radio IDs, Talkgroups &amp; Privacy</h3>
                <ul>
                  <li>
                    <strong>Radio ID (Source)</strong>: Static per physical radio handset or dispatch
                    console — it does not change when the user switches Talkgroups or LCNs.
                  </li>
                  <li>
                    <strong>Talkgroup (TG)</strong>: Shared destination channel that multiple radios
                    listen to (e.g. a department or regional net). Private calls target a single
                    Radio ID instead.
                  </li>
                  <li>
                    <strong>Color Code (CC 0–15)</strong>: Identifies which repeater site a burst
                    belongs to.
                  </li>
                  <li>
                    <strong>CLEAR vs. ENC</strong>: Unencrypted (<code>CLEAR</code>) calls decode to
                    live speech. Encrypted (<code>ENC</code>) calls are detected and logged, but
                    their audio is automatically muted.
                  </li>
                </ul>
              </section>
            </div>
          )}

          {tab === 'interface' && (
            <div className="dmr-help-sections">
              <section className="dmr-help-card">
                <h3>Quick Start</h3>
                <ol>
                  <li>
                    Tune your VFO onto a 12.5 kHz DMR carrier in <strong>Spectrum</strong> view (or
                    pick a quick band in the right rail) and switch <strong>DMR On</strong>.
                  </li>
                  <li>
                    Choose a live voice mode in the top bar: <strong>Auto</strong> plays one active
                    call cleanly at a time without channel mixing, <strong>TS1 / TS2</strong> locks
                    to a single timeslot, and <strong>Mute</strong> silences live audio while still
                    decoding/recording.
                  </li>
                  <li>
                    Click <strong>● Record</strong> to automatically save every unencrypted call as
                    an isolated 48 kHz WAV clip (even calls running simultaneously on background
                    channels!).
                  </li>
                </ol>
              </section>

              <section className="dmr-help-card">
                <h3>Tier III Auto-Follow, Multi-TSCC &amp; LCN Maps</h3>
                <p>
                  When one or more Tier III Control Channels are locked, the top pill switches to{' '}
                  <strong>TIER III TSCC</strong> and the <strong>Tier III TSCC Sites</strong> card
                  tracks every site independently.
                </p>
                <ul>
                  <li>
                    <strong>Multiple TSCCs at once</strong>: Click <strong>+ Pin VFO</strong> or
                    enter up to <strong>4 extra in-span TSCC MHz</strong> frequencies (or pin them
                    in Monitor → Parallel Decode). Every site decodes concurrently and resolves its
                    own grants using its own saved <strong>LCN Map</strong>.
                  </li>
                  <li>
                    Turn on <strong>Auto-Follow</strong> to automatically spawn up to{' '}
                    <strong>6 parallel in-span Traffic Channels</strong> across all monitored sites
                    while leaving every Control Channel locked.
                  </li>
                  <li>
                    Click any site pill, then click <strong>LCN Map</strong> to configure that
                    site&apos;s <strong>Base MHz</strong>, <strong>Ref LCN</strong>, and{' '}
                    <strong>Step kHz</strong> (usually <code>12.5</code>).
                  </li>
                  <li>
                    Drag the horizontal grab handles beneath the Visualizer and Timeline to resize
                    either pane (double-click a handle to reset).
                  </li>
                </ul>
              </section>

              <section className="dmr-help-card">
                <h3>Visualizer, Multidimensional Timeline &amp; Audio Pinning</h3>
                <ul>
                  <li>
                    <strong>Animated Stage</strong>: Left column shows active calling{' '}
                    <strong>Radios</strong>, the center hub shows live{' '}
                    <strong>TDMA / parallel LCN pipes</strong> plus the active{' '}
                    <strong>AMBE+2 voice waveform</strong>, and the right column shows clickable{' '}
                    <strong>Talkgroups / Channels</strong> (click any right node to filter the
                    Conversations list).
                  </li>
                  <li>
                    <strong>Multidimensional Timeline</strong>: Switch between{' '}
                    <strong>By Channel</strong> (stacked <code>CC</code> + simultaneous{' '}
                    <code>LCN · TS</code> rows) and <strong>By Talkgroup</strong> (merges multi-LCN
                    conversations onto one row). Click any bar to jump to that transmission — bars
                    marked <code>▶</code> immediately play their recorded WAV clip.
                  </li>
                  <li>
                    <strong>📌 Pinning Live Audio</strong>: Only one channel speaks at a time so
                    audio never overlaps. Click any <strong>timeline lane label</strong>, a{' '}
                    <strong>Parallel RF Channel → Listen</strong> button, or a{' '}
                    <strong>Conversation → 📌 Listen</strong> button to lock your speaker to that
                    specific channel or Talkgroup while other channels keep decoding and recording in
                    parallel.
                  </li>
                </ul>
              </section>

              <section className="dmr-help-card">
                <h3>Tabs: Conversations · Radios · Recordings · Contacts</h3>
                <ul>
                  <li>
                    <strong>Conversations</strong>: Groups overs by Talkgroup or Private Call with
                    caller avatars, durations, LCN/TS tags, inline replay, and quick contact editing.
                  </li>
                  <li>
                    <strong>Radios</strong>: Directory of every heard Radio ID with call counts,
                    over-the-air Talker Aliases, SMS snippets, and GPS fixes (with a 1-click{' '}
                    <strong>Radar ↗</strong> jump).
                  </li>
                  <li>
                    <strong>Recordings</strong>: Searchable library of captured WAV clips (synced to
                    the master volume/mute controls) with one-click <strong>Save WAV</strong>.
                  </li>
                  <li>
                    <strong>Contacts</strong>: Save colour-coded names &amp; notes for Radio IDs and
                    Talkgroups, pick from heard unaliased IDs, or{' '}
                    <strong>Import CSV / JSON</strong> (supports RadioID.net CSV). All DMR contacts
                    sync automatically with <strong>Packet Console Source Aliases</strong>.
                  </li>
                </ul>
              </section>
            </div>
          )}

          {tab === 'glossary' && (
            <div className="dmr-help-glossary-wrap">
              <input
                type="search"
                className="dmr-search-input"
                placeholder="Filter acronyms (e.g. LCN, TDMA, TSCC, CSBK, AMBE, TG)…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                autoFocus
              />
              {filteredGlossary.length === 0 ? (
                <div className="dmr-empty-panel">
                  <div className="dmr-empty-title">No matching terms</div>
                </div>
              ) : (
                <div className="dmr-glossary-grid">
                  {filteredGlossary.map((item) => (
                    <div key={item.term} className="dmr-glossary-item">
                      <div className="dmr-glossary-top">
                        <strong className="mono accent-text">{item.term}</strong>
                        <span className="dmr-glossary-cat">{item.category}</span>
                      </div>
                      <div className="dmr-glossary-full">{item.full}</div>
                      <p className="dmr-glossary-desc">{item.desc}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="kbd-modal-footer">
          <span>ETSI TS 102 361-1/2/3/4 · Pure-browser 4-FSK PHY &amp; AMBE+2 vocoder</span>
          <span>Press Esc to close</span>
        </div>
      </div>
    </div>
  );
};
