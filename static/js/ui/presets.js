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

    _applySettingsToUI(s) {
        Object.assign(this.settings, s);

        // Defaults for presets saved before these fields existed
        // Presets from before 'mapping' existed stored only viewMode
        if (!s.mapping) {
            const vm = s.viewMode || '2d';
            this.settings.mapping = vm === '2d' ? 'spec2d' : 'spec3d';
            this.settings.spec3dStyle = vm === '2d' ? (this.settings.spec3dStyle || 'surface') : vm;
        }
        if (this.settings.heightScale3d == null) this.settings.heightScale3d = 0.6;
        if (s.minDb == null) this.settings.minDb = -100;
        if (s.smoothingMs == null) this.settings.smoothingMs = 10;
        if (s.maxDb == null) this.settings.maxDb = -30;
        // Spectral pipeline stages A / C (presets from before they existed);
        // an analysis method that is not implemented falls back to STFT
        if (!REPRESENTATIONS[s.analysis]?.implemented) this.settings.analysis = 'stft';
        if (s.levelMode !== 'db') this.settings.levelMode = 'db';
        if (!FREQ_SCALES[s.scale]) this.settings.scale = 'linear';
        // Presets from before the custom STFT stored an FFT size (= window length)
        if (s.windowMs == null) this.settings.windowMs = s.fftSize
            ? Math.round(s.fftSize / (this.settings.sampleRate || 44100) * 1000) : WINDOW_MS_DEFAULT;
        if (!STFT_WINDOWS[s.windowType]) this.settings.windowType = 'blackman';
        delete this.settings.fftSize;

        const setRadio = (name, value) => {
            const el = document.querySelector(`input[name="${name}"][value="${value}"]`);
            if (el) el.checked = true;
        };

        this._syncWindowUI();
        setRadio('scale-radio', this.settings.scale);
        setRadio('analysis-radio', this.settings.analysis);
        setRadio('levelmode-radio', this.settings.levelMode);
        setRadio('colormap-radio', s.colormap);
        setRadio('speed-radio', s.scrollSpeed);
        setRadio('direction-radio', s.scrollDirection);
        // Presets saved before the time layout existed were all edge layout
        // Centre ('head') was folded into Edge, which now starts one third in
        if (s.timeLayout === 'head') this.settings.timeLayout = 'edge';
        if (!TIME_LAYOUTS[this.settings.timeLayout]) this.settings.timeLayout = 'edge';
        setRadio('timelayout-radio', this.settings.timeLayout);
        if (!RADIAL_SHAPES[this.settings.radialShape]) this.settings.radialShape = 'half';
        setRadio('radialshape-radio', this.settings.radialShape);
        setRadio('background-radio', s.backgroundStyle);
        // pitch mapping (presets from before it existed keep the defaults)
        const P = { pitchStyle: 'ribbon', pitchTimeMode: 'scroll', pitchSweepS: 4, pitchK: 2.0, pitchRef: 'moving', pitchRefMs: 300, pitchScale: 'log', pitchMin: 70, pitchMax: 500,
                    pitchShowRaw: true, pitchUnderlay: true, pitchColor: '#FF6A3D',
                    pitchVoicingDb: -55, pitchThreshold: 0.15, pitchLoudRangeDb: 40 };
        for (const key in P) if (s[key] == null) this.settings[key] = P[key];
        const st = this.settings;
        document.getElementById('pitchK').value = st.pitchK;
        document.getElementById('pitchKValue').textContent = `×${(+st.pitchK).toFixed(2)}`;
        document.getElementById('pitchRefMs').value = st.pitchRefMs;
        document.getElementById('pitchRefMsValue').textContent = `${st.pitchRefMs} ms`;
        document.getElementById('pitchLoudRangeDb').value = st.pitchLoudRangeDb;
        document.getElementById('pitchMin').value = st.pitchMin;
        document.getElementById('pitchMinValue').textContent = `${st.pitchMin} Hz`;
        document.getElementById('pitchMax').value = st.pitchMax;
        document.getElementById('pitchMaxValue').textContent = `${st.pitchMax} Hz`;
        document.getElementById('pitchShowRaw').checked = st.pitchShowRaw;
        document.getElementById('pitchColor').value = st.pitchColor;
        document.getElementById('pitchVoicingDb').value = st.pitchVoicingDb;
        document.getElementById('pitchVoicingDbValue').textContent = `−${Math.abs(st.pitchVoicingDb)} dBFS`;
        document.getElementById('pitchThreshold').value = st.pitchThreshold;
        document.getElementById('pitchThresholdValue').textContent = (+st.pitchThreshold).toFixed(2);
        setRadio('pitchref-radio', st.pitchRef);
        setRadio('pitchscale-radio', st.pitchScale);
        setRadio('pitchstyle-radio', st.pitchStyle);
        setRadio('timemode-radio', st.pitchTimeMode);
        document.getElementById('pitchSweepS').value = st.pitchSweepS;
        document.getElementById('pitchSweepSValue').textContent = `${(+st.pitchSweepS).toFixed(1)} s`;
        this.syncPitchStyleUI();

        if (!s.spec3dCamera) this.settings.spec3dCamera = 'front';
        if (!s.spec3dFade) this.settings.spec3dFade = 'distance';
        if (s.spec3dLighting == null) this.settings.spec3dLighting = false;
        setRadio('style3d-radio', this.settings.spec3dStyle);
        setRadio('camera3d-radio', this.settings.spec3dCamera);
        setRadio('fade3d-radio', this.settings.spec3dFade);
        document.getElementById('lighting3dCheck').checked = this.settings.spec3dLighting;
        this.applyCameraPreset(this.settings.spec3dCamera);
        this.setMapping(this.settings.mapping, { silent: true });
        document.getElementById('heightScale3d').value = this.settings.heightScale3d;
        document.getElementById('heightScale3dValue').textContent = this.settings.heightScale3d.toFixed(2);

        const softEdgeCheck = document.getElementById('softEdgeCheck');
        softEdgeCheck.checked = this.settings.softEdge;

        // the shared vertical axis (presets from before it was shared keep their spectrogram range)
        const st2 = this.settings;
        const ceiling = Math.max(st2.maxFreq, getCeiling() >= st2.maxFreq ? getCeiling() : st2.maxFreq);
        document.getElementById('maxFreqInput').value = ceiling;
        document.getElementById('minFreq').value = freqToSlider(st2.minFreq, ceiling, st2.scale);
        document.getElementById('maxFreq').value = freqToSlider(st2.maxFreq, ceiling, st2.scale);
        document.getElementById('minFreqLabel').textContent = `${st2.minFreq} Hz`;
        document.getElementById('maxFreqLabel').textContent = `${st2.maxFreq} Hz`;

        document.getElementById('noiseThreshold').value = this.settings.noiseThreshold;
        document.getElementById('noiseThresholdValue').textContent = `${this.settings.noiseThreshold}%`;
        this.updateNoiseVisualization();

        document.getElementById('trailLength').value = this.settings.trailLength;
        document.getElementById('trailLengthValue').textContent = persistenceSeconds(this.settings.trailLength).toFixed(1) + ' s';
        document.getElementById('smoothingMs').value = this.settings.smoothingMs;
        document.getElementById('smoothingMsValue').textContent = `${this.settings.smoothingMs} ms`;

        if (this.syncDbUI) this.syncDbUI();

        document.getElementById('boostIntensity').value = this.settings.boostIntensity;
        document.getElementById('boostIntensityValue').textContent = parseFloat(this.settings.boostIntensity).toFixed(1);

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
