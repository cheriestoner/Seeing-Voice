// Custom presets: save / load / delete / export (localStorage), plus the fullscreen preset switcher.

class PresetsMethods {
    _getCustomPresets() {
        try {
            return JSON.parse(localStorage.getItem('seeing_sound_presets') || '{}');
        } catch {
            return {};
        }
    }

    _saveCustomPreset(name) {
        const presets = this._getCustomPresets();
        const { sampleRate, ...saveable } = this.settings;
        presets[name] = { ...saveable };
        localStorage.setItem('seeing_sound_presets', JSON.stringify(presets));
        this._renderCustomPresets();
    }

    _deleteCustomPreset(name) {
        const presets = this._getCustomPresets();
        delete presets[name];
        localStorage.setItem('seeing_sound_presets', JSON.stringify(presets));
        this._renderCustomPresets();
    }

    /**
     * Load a settings object into the engine: fills in defaults for fields
     * that older presets do not have and derives the renderer state
     * (viewMode, 3D camera). No DOM — every page (workbench or simple) uses
     * this, then refreshes its own controls.
     */
    applySettings(s) {
        Object.assign(this.settings, s);
        const st = this.settings;

        // Defaults for presets saved before these fields existed
        // Presets from before 'mapping' existed stored only viewMode
        if (!s.mapping) {
            const vm = s.viewMode || '2d';
            st.mapping = vm === '2d' ? 'spec2d' : 'spec3d';
            st.spec3dStyle = vm === '2d' ? (st.spec3dStyle || 'surface') : vm;
        }
        if (st.heightScale3d == null) st.heightScale3d = 0.6;
        if (s.minDb == null) st.minDb = -100;
        if (s.smoothingMs == null) st.smoothingMs = 10;
        if (s.maxDb == null) st.maxDb = -30;
        // Spectral pipeline stages A / C (presets from before they existed);
        // an analysis method that is not implemented falls back to STFT
        if (!REPRESENTATIONS[s.analysis]?.implemented) st.analysis = 'stft';
        if (s.levelMode !== 'db') st.levelMode = 'db';
        if (!FREQ_SCALES[s.scale]) st.scale = 'linear';
        // Presets from before the custom STFT stored an FFT size (= window length)
        if (s.windowMs == null) st.windowMs = s.fftSize
            ? Math.round(s.fftSize / (st.sampleRate || 44100) * 1000) : WINDOW_MS_DEFAULT;
        if (!STFT_WINDOWS[s.windowType]) st.windowType = 'blackman';
        delete st.fftSize;
        // Presets saved before the time layout existed were all edge layout
        // Centre ('head') was folded into Edge, which now starts one third in
        if (s.timeLayout === 'head') st.timeLayout = 'edge';
        if (!TIME_LAYOUTS[st.timeLayout]) st.timeLayout = 'edge';
        if (!RADIAL_SHAPES[st.radialShape]) st.radialShape = 'half';
        // pitch mapping (presets from before it existed keep the defaults)
        const P = { pitchStyle: 'ribbon', pitchTimeMode: 'scroll', pitchSweepS: 4, pitchK: 2.0, pitchRef: 'moving', pitchRefMs: 300, pitchScale: 'log', pitchMin: 70, pitchMax: 500,
                    pitchShowRaw: true, pitchUnderlay: true, pitchColor: '#FF6A3D',
                    pitchVoicingDb: -55, pitchThreshold: 0.15, pitchLoudRangeDb: 40 };
        for (const key in P) if (s[key] == null) st[key] = P[key];
        if (!s.spec3dCamera) st.spec3dCamera = 'front';
        if (!s.spec3dFade) st.spec3dFade = 'distance';
        if (s.spec3dLighting == null) st.spec3dLighting = false;

        // derived renderer state
        st.viewMode = st.mapping === 'spec3d' ? st.spec3dStyle : '2d';
        this.applyCameraPreset(st.spec3dCamera);
        this.applyDbRange();
        if (this._pitch) this._pitch.sparks.length = 0;
    }

    /** Workbench: load settings, then bring every panel control in line with them. */
    _applySettingsToUI(s) {
        this.applySettings(s);
        this._syncResearcherUI();
    }

    /** Every workbench control from this.settings (index.html only). */
    _syncResearcherUI() {
        const st = this.settings;
        const setRadio = (name, value) => {
            const el = document.querySelector(`input[name="${name}"][value="${value}"]`);
            if (el) el.checked = true;
        };
        const byId = (id) => document.getElementById(id);

        this._syncWindowUI();
        setRadio('scale-radio', st.scale);
        setRadio('analysis-radio', st.analysis);
        setRadio('levelmode-radio', st.levelMode);
        setRadio('colormap-radio', st.colormap);
        setRadio('speed-radio', st.scrollSpeed);
        setRadio('direction-radio', st.scrollDirection);
        setRadio('timelayout-radio', st.timeLayout);
        setRadio('radialshape-radio', st.radialShape);
        setRadio('background-radio', st.backgroundStyle);

        byId('pitchK').value = st.pitchK;
        byId('pitchKValue').textContent = `×${(+st.pitchK).toFixed(2)}`;
        byId('pitchRefMs').value = st.pitchRefMs;
        byId('pitchRefMsValue').textContent = `${st.pitchRefMs} ms`;
        byId('pitchLoudRangeDb').value = st.pitchLoudRangeDb;
        byId('pitchMin').value = st.pitchMin;
        byId('pitchMinValue').textContent = `${st.pitchMin} Hz`;
        byId('pitchMax').value = st.pitchMax;
        byId('pitchMaxValue').textContent = `${st.pitchMax} Hz`;
        byId('pitchShowRaw').checked = st.pitchShowRaw;
        byId('pitchColor').value = st.pitchColor;
        byId('pitchVoicingDb').value = st.pitchVoicingDb;
        byId('pitchVoicingDbValue').textContent = `−${Math.abs(st.pitchVoicingDb)} dBFS`;
        byId('pitchThreshold').value = st.pitchThreshold;
        byId('pitchThresholdValue').textContent = (+st.pitchThreshold).toFixed(2);
        setRadio('pitchref-radio', st.pitchRef);
        setRadio('pitchscale-radio', st.pitchScale);
        setRadio('pitchstyle-radio', st.pitchStyle);
        setRadio('timemode-radio', st.pitchTimeMode);
        byId('pitchSweepS').value = st.pitchSweepS;
        byId('pitchSweepSValue').textContent = `${(+st.pitchSweepS).toFixed(1)} s`;
        this.syncPitchStyleUI();

        setRadio('style3d-radio', st.spec3dStyle);
        setRadio('camera3d-radio', st.spec3dCamera);
        setRadio('fade3d-radio', st.spec3dFade);
        byId('lighting3dCheck').checked = st.spec3dLighting;
        this.setMapping(st.mapping, { silent: true });
        byId('heightScale3d').value = st.heightScale3d;
        byId('heightScale3dValue').textContent = st.heightScale3d.toFixed(2);

        byId('softEdgeCheck').checked = st.softEdge;

        // the shared vertical axis (presets from before it was shared keep their spectrogram range)
        const ceiling = Math.max(st.maxFreq, getCeiling() >= st.maxFreq ? getCeiling() : st.maxFreq);
        byId('maxFreqInput').value = ceiling;
        byId('minFreq').value = freqToSlider(st.minFreq, ceiling, st.scale);
        byId('maxFreq').value = freqToSlider(st.maxFreq, ceiling, st.scale);
        byId('minFreqLabel').textContent = `${st.minFreq} Hz`;
        byId('maxFreqLabel').textContent = `${st.maxFreq} Hz`;

        byId('noiseThreshold').value = st.noiseThreshold;
        byId('noiseThresholdValue').textContent = `${st.noiseThreshold}%`;
        this.updateNoiseVisualization();

        byId('trailLength').value = st.trailLength;
        byId('trailLengthValue').textContent = persistenceSeconds(st.trailLength).toFixed(1) + ' s';
        byId('smoothingMs').value = st.smoothingMs;
        byId('smoothingMsValue').textContent = `${st.smoothingMs} ms`;

        if (this.syncDbUI) this.syncDbUI();

        byId('boostIntensity').value = st.boostIntensity;
        byId('boostIntensityValue').textContent = parseFloat(st.boostIntensity).toFixed(1);

        this.updateSegmentedControlIndicators();
        this.updateRangeSliderTrack();
        this.updateFrequencyScale();
    }

    _exportPresets() {
        const presets = this._getCustomPresets();
        const blob = new Blob([JSON.stringify(presets, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'seeing_sound_presets.json';
        a.click();
        URL.revokeObjectURL(url);
    }

    /** The preset dropdown in the top bar, plus the pills shown in participant view. */
    _renderCustomPresets() {
        const select = document.getElementById('presetSelect');
        const switcher = document.getElementById('fullscreen-preset-switcher');
        const presets = this._getCustomPresets();
        if (select) {
            select.replaceChildren();
            const def = new Option('Default', '');
            select.add(def);
            Object.keys(presets).forEach(name => select.add(new Option(name, name)));
            select.value = this._activePresetName && presets[this._activePresetName] ? this._activePresetName : '';
        }
        const del = document.getElementById('deletePresetBtn');
        if (del) del.hidden = !(this._activePresetName && presets[this._activePresetName]);
        if (switcher) {
            switcher.replaceChildren();
            Object.entries(presets).forEach(([name, settings]) => {
                const pill = document.createElement('button');
                pill.type = 'button';
                pill.className = 'fullscreen-preset-pill' + (name === this._activePresetName ? ' active' : '');
                pill.textContent = name;
                pill.addEventListener('click', () => {
                    this._applySettingsToUI(settings);
                    this._activePresetName = name;
                    this._renderCustomPresets();
                });
                switcher.appendChild(pill);
            });
        }
        if (this.updateStatusSummary) this.updateStatusSummary();
    }
}

mixin(SeeingSound, PresetsMethods);

// ── Hand-over between the two pages ──────────────────────────────────────
// The simple page and the workbench pass the current settings in the URL
// hash (#settings=…), so "open in the other view" keeps exactly what is on
// screen, also across devices (the link can be copied). sampleRate is the
// device's own and is never passed.
function settingsHandoffURL(page, settings) {
    const { sampleRate, ...rest } = settings;
    return `${page}#settings=${encodeURIComponent(JSON.stringify(rest))}`;
}
function readSettingsHandoff() {
    const m = (location.hash || '').match(/^#settings=(.+)$/);
    if (!m) return null;
    try {
        const s = JSON.parse(decodeURIComponent(m[1]));
        // drop the hash so a reload starts from the page's own defaults
        history.replaceState(null, '', location.pathname + location.search);
        return s && typeof s === 'object' ? s : null;
    } catch (e) {
        return null;
    }
}
