// Simple demo page (simple.html): a few controls, each of which sets one or
// more engine settings. The engine, the renderers and the layer / layout
// logic (setLayers, setTimeLayout, … in layout.js) are the workbench's own;
// only the controls differ. "Researcher view" opens the workbench with the
// current settings, and the workbench's "Simple view" comes back here.
//
//   Spectrogram  On / Off              ┐ layers → mapping, pitchUnderlay,
//   Features     Off / Ribbon / Plume  ┘ pitchStyle (at least one stays on)
//   Layout       Edge / Mirror / Sunrise / Circle → timeLayout (+ radialShape)
//   Voice        Male / Female / Child / All → f₀ search range + shown range
//   Detail level → STFT window length (short = pulses, long = harmonics)
//   Contrast     → dB range width above the floor (narrower = more contrast)
//   Exaggeration → Feature Marks gain k
//   Trail        → persistence
//   Background   Night / Paper
//   Calibrate    → 3 s of quiet sets the dB floor and the voicing level

// f₀ search range (YIN) and the shown frequency range for each voice
const SIMPLE_VOICES = {
    male:   { pitchMin: 60,  pitchMax: 300,  minFreq: 50,  maxFreq: 3000 },
    female: { pitchMin: 120, pitchMax: 600,  minFreq: 100, maxFreq: 5000 },
    child:  { pitchMin: 200, pitchMax: 1000, minFreq: 150, maxFreq: 6000 },
    all:    { pitchMin: 70,  pitchMax: 1000, minFreq: 50,  maxFreq: 5000 },
};
// What the page starts with (on top of the engine defaults in core.js)
const SIMPLE_DEFAULTS = {
    mapping: 'pitch', pitchStyle: 'ribbon', pitchUnderlay: true,
    timeLayout: 'mirror', radialShape: 'half',
    scale: 'log', ...SIMPLE_VOICES.all,
    // Edge + Features would sweep by default; scroll keeps time moving the
    // same way whether Features are on or off
    pitchTimeMode: 'scroll',
    pitchK: 1,   // Exaggeration starts with no exaggeration
    backgroundStyle: 'dark',
};
// Always true on this page, also for settings handed over from the
// workbench: Edge scrolls (never sweeps, so "now" stays one third in from
// the right edge) and history moves from right to left.
const SIMPLE_FIXED = { pitchTimeMode: 'scroll', scrollDirection: 'left' };
const SIMPLE_CALIBRATE_S = 3;

class SimpleMethods {
    initSimpleUI() {
        const $ = (id) => document.getElementById(id);
        this._s = {
            detail: $('s-detail'), contrast: $('s-contrast'), exag: $('s-exag'), trail: $('s-trail'),
            calibrate: $('s-calibrate'),
        };

        this.applySettings(SIMPLE_DEFAULTS);
        const handed = readSettingsHandoff();
        if (handed) this.applySettings(handed);
        Object.assign(this.settings, SIMPLE_FIXED);

        // ── Start / stop (top bar + the round copy in full screen) ──────
        const toggle = () => (this.isRunning ? this.stop() : this.start());
        $('startButton').addEventListener('click', toggle);
        $('stageStartBtn').addEventListener('click', toggle);
        document.addEventListener('seeingsound:running', (e) => {
            $('stageStartBtn').classList.toggle('active', e.detail.running);
        });

        // ── Layers ──────────────────────────────────────────────────────
        this._onRadio('s-spec', (v) => this.setLayers({ spec: v === 'on' ? '2d' : 'off' }));
        this._onRadio('s-marks', (v) => this.setLayers({ marks: v }));

        // ── Layout ──────────────────────────────────────────────────────
        this._onRadio('s-layout', (v) => {
            if (v === 'sunrise' || v === 'circle') {
                this.setRadialShape(v === 'circle' ? 'full' : 'half');
                this.setTimeLayout('radial');
            } else {
                this.setTimeLayout(v);
            }
        });

        // ── Voice ───────────────────────────────────────────────────────
        this._onRadio('s-voice', (v) => {
            Object.assign(this.settings, SIMPLE_VOICES[v]);
            if (this._pitch) this._pitch.refState = NaN;
            this.updateFrequencyScale();
        });

        // ── Sliders ─────────────────────────────────────────────────────
        const s = this._s;
        s.detail.addEventListener('input', () => {
            this.settings.windowMs = Math.round(windowMsFromSlider(+s.detail.value));
            this.updateFrequencyScale();   // bin width moves the bottom of a log axis
        });
        s.contrast.addEventListener('input', () => {
            // keep the floor (set by Calibrate), move the ceiling
            const gap = s.contrast.max - s.contrast.value + +s.contrast.min;   // right = narrower = more contrast
            this.settings.maxDb = Math.min(0, this.settings.minDb + gap);
            this.applyDbRange();
        });
        s.exag.addEventListener('input', () => { this.settings.pitchK = +s.exag.value; });
        s.trail.addEventListener('input', () => { this.settings.trailLength = +s.trail.value; });

        this._onRadio('s-bg', (v) => { this.settings.backgroundStyle = v; });
        s.calibrate.addEventListener('click', () => this._simpleCalibrate());

        // ── Researcher view, full screen ────────────────────────────────
        $('researcherViewBtn').addEventListener('click', () => {
            if (this.isRunning) this.stop();
            location.href = settingsHandoffURL('index.html', this.settings);
        });
        const container = document.querySelector('.spectrogram-container');
        const setFull = (on) => {
            container.classList.toggle('expanded', on);
            requestAnimationFrame(() => this.setupHighDpiCanvas());
        };
        $('fullscreenBtn').addEventListener('click', () => setFull(true));
        $('exitFullBtn').addEventListener('click', () => setFull(false));
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && container.classList.contains('expanded')) setFull(false);
        });

        // Keep the WebGL drawing buffer matched to the stage size
        if (window.ResizeObserver) {
            let pending = false;
            new ResizeObserver(() => {
                if (pending) return;
                pending = true;
                requestAnimationFrame(() => { pending = false; this.setupHighDpiCanvas(); });
            }).observe(container);
        }
        window.addEventListener('resize', () => this._simpleIndicators());

        this.setMapping(this.settings.mapping, { silent: true });
        this._simpleSync();
    }

    /** Radio group `name` → handler, then refresh the page. */
    _onRadio(name, fn) {
        document.querySelectorAll(`input[name="${name}"]`).forEach(r =>
            r.addEventListener('change', () => { fn(r.value); this._simpleSync(); }));
    }

    /** Every simple control from this.settings, plus what applies right now. */
    _simpleSync() {
        const st = this.settings, s = this._s;
        const check = (name, value) => {
            document.querySelectorAll(`input[name="${name}"]`).forEach(r => { r.checked = r.value === value; });
        };
        const { marks, spec } = this.layerState();
        const specOn = spec !== 'off' && marks !== 'flight';
        check('s-spec', specOn ? 'on' : 'off');
        check('s-marks', marks);   // Line / Flight (from the workbench) leave none checked
        // at least one layer: the other one's Off is not available
        document.getElementById('s-marks-off').disabled = !specOn;
        document.getElementById('s-spec-off').disabled = marks === 'off';

        const layout = st.timeLayout === 'radial' ? (st.radialShape === 'full' ? 'circle' : 'sunrise') : st.timeLayout;
        check('s-layout', layout);
        const voice = Object.keys(SIMPLE_VOICES).find(k => {
            const v = SIMPLE_VOICES[k];
            return v.pitchMin === st.pitchMin && v.pitchMax === st.pitchMax && v.minFreq === st.minFreq && v.maxFreq === st.maxFreq;
        });
        check('s-voice', voice || '');
        check('s-bg', st.backgroundStyle === 'white' ? 'white' : st.backgroundStyle === 'dark' ? 'dark' : '');

        s.detail.value = sliderFromWindowMs(st.windowMs);
        const gap = Math.max(+s.contrast.min, Math.min(+s.contrast.max, st.maxDb - st.minDb));
        s.contrast.value = +s.contrast.max - gap + +s.contrast.min;
        s.exag.value = st.pitchK;
        s.trail.value = st.trailLength;

        // controls that do nothing with the current layers: dimmed, reason on hover
        const off = (id, why) => {
            const el = document.getElementById(id);
            el.classList.toggle('is-off', !!why);
            el.title = why || '';
        };
        off('s-detail-ctl', specOn ? null : 'Only for the spectrogram');
        off('s-contrast-ctl', specOn ? null : 'Only for the spectrogram');
        off('s-exag-ctl', marks === 'off' ? 'Only for Features' : null);

        this.updateStatusSummary();   // ground colour of the stage; the rest is workbench-only
        this._simpleIndicators();
    }

    /** Segmented-control highlights and slider fills on this page. */
    _simpleIndicators() {
        document.querySelectorAll('#simpleDock .segmented-control').forEach(sc => {
            const radios = [...sc.querySelectorAll('input[type="radio"]')];
            const i = radios.findIndex(r => r.checked);
            const ind = sc.querySelector('.selection-indicator');
            if (!ind) return;
            ind.style.visibility = i < 0 ? 'hidden' : '';
            if (i >= 0) ind.style.transform = `translateX(calc(${i} * (100% + 2px)))`;
        });
        this.syncSliderFills();
    }

    /**
     * Calibrate: listen to SIMPLE_CALIBRATE_S seconds of quiet, then put the
     * dB floor just above the background noise in the shown band (keeping
     * the Contrast width) and the voicing level 10 dB above its RMS level.
     */
    async _simpleCalibrate() {
        const btn = this._s.calibrate;
        if (btn.classList.contains('is-busy')) return;
        if (!this.isRunning) await this.start();
        if (!this.isRunning) return;
        btn.classList.add('is-busy');
        const label = btn.textContent;
        const floors = [], rmss = [];
        const t0 = performance.now();
        await new Promise(resolve => {
            const tick = () => {
                const left = SIMPLE_CALIBRATE_S - (performance.now() - t0) / 1000;
                btn.textContent = `Quiet please… ${Math.max(0, Math.ceil(left))}`;
                const st = this._stft, tap = this._tap;
                if (st && st.mag && tap) {
                    const nyq = this.settings.sampleRate / 2, n = st.bins;
                    const i0 = Math.max(1, Math.floor(this.settings.minFreq / nyq * n));
                    const i1 = Math.min(n, Math.ceil(this.settings.maxFreq / nyq * n));
                    const dbs = [];
                    for (let i = i0; i < i1; i++) dbs.push(20 * Math.log10(st.mag[i] + 1e-12));
                    dbs.sort((a, b) => a - b);
                    if (dbs.length) floors.push(dbs[Math.floor(dbs.length * 0.95)]);   // nearly all noise bins
                    let e = 0;
                    for (let i = 0; i < tap.length; i++) e += tap[i] * tap[i];
                    rmss.push(10 * Math.log10(e / tap.length + 1e-24));
                }
                if (left <= 0 || !this.isRunning) resolve(); else setTimeout(tick, 50);
            };
            tick();
        });
        btn.classList.remove('is-busy');
        btn.textContent = label;
        if (floors.length < 10) return;
        const median = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
        const st = this.settings, gap = st.maxDb - st.minDb;
        st.minDb = Math.round(Math.max(-150, Math.min(-30, median(floors) + 3)));
        st.maxDb = Math.min(0, st.minDb + gap);
        st.pitchVoicingDb = Math.round(Math.max(-80, Math.min(-25, median(rmss) + 10)));
        this.applyDbRange();
        this._simpleSync();
        this.showNotification(`Calibrated: floor ${st.minDb} dB, voicing ${st.pitchVoicingDb} dBFS.`, 'info');
    }
}

mixin(SeeingSound, SimpleMethods);
