// Layout: the workbench shell — top bar (start, presets, full screen), the
// settings panel (Analyse / Layers / Layout tabs), the layer model, which
// settings apply right now (syncRelevance), the "Tune together" strip and the
// status line on the canvas.
//
// Layer model → renderer settings (the renderers still read `mapping`):
//   Feature Marks off, Spectrogram 2D  → mapping 'spec2d'
//   Feature Marks off, Spectrogram 3D  → mapping 'spec3d'
//   Feature Marks on,  Spectrogram 2D  → mapping 'pitch', pitchUnderlay true
//   Feature Marks on,  Spectrogram off → mapping 'pitch', pitchUnderlay false
// Feature Marks over a 3D spectrogram is not drawn yet, and at least one
// layer is always on. Both layers share one vertical frequency axis
// (settings.minFreq / maxFreq / scale, see spectralAxis()).

const COLORMAP_NAMES = { reversed_greyscale: 'Ink', viridis: 'Viridis', experimental: 'Crossmodal', greyscale: 'Greyscale' };
const GROUND_NAMES = { white: 'Paper', dark: 'Night', transparent: 'Clear' };
const MARK_NAMES = { line: 'Line', ribbon: 'Ribbon', plume: 'Plume', flight: 'Flight' };
const PANELS = ['analyse', 'layers', 'layout'];

class LayoutMethods {
    initLayout() {
        const app = document.querySelector('.app');
        // the settings as they are before any preset is loaded = the defaults (Reset)
        this._defaults = JSON.parse(JSON.stringify(this.settings));

        // ── Tabs ────────────────────────────────────────────────────────
        const tabs = [...document.querySelectorAll('.tab[data-panel]')];
        const sections = [...document.querySelectorAll('.panel-section[data-section]')];
        this.openPanel = (name) => {
            if (!PANELS.includes(name)) name = 'layers';
            tabs.forEach(t => {
                const on = t.dataset.panel === name;
                t.classList.toggle('is-active', on);
                t.setAttribute('aria-selected', String(on));
            });
            sections.forEach(s => s.classList.toggle('is-active', s.dataset.section === name));
            try { localStorage.setItem('seeing_sound_panel', name); } catch (e) { /* ignore */ }
            requestAnimationFrame(() => { this.updateSegmentedControlIndicators(); this.syncSliderFills(); });
        };
        tabs.forEach(t => t.addEventListener('click', () => this.openPanel(t.dataset.panel)));
        let last = null;
        try { last = localStorage.getItem('seeing_sound_panel'); } catch (e) { /* ignore */ }
        this.openPanel(last || 'layers');

        // ── Layer list: which layer's card is shown ─────────────────────
        let sel = null;
        try { sel = localStorage.getItem('seeing_sound_layer'); } catch (e) { /* ignore */ }
        this.selectLayer = (name) => {
            if (name !== 'marks' && name !== 'spec') name = 'marks';
            this._selLayer = name;
            document.querySelectorAll('.lyr[data-layer]').forEach(b => b.classList.toggle('is-selected', b.dataset.layer === name));
            document.querySelectorAll('[data-layer-card]').forEach(c => c.classList.toggle('is-selected', c.dataset.layerCard === name));
            try { localStorage.setItem('seeing_sound_layer', name); } catch (e) { /* ignore */ }
            requestAnimationFrame(() => { this.updateSegmentedControlIndicators(); this.syncSliderFills(); });
        };
        document.querySelectorAll('.lyr[data-layer]').forEach(b => b.addEventListener('click', () => this.selectLayer(b.dataset.layer)));
        this.selectLayer(sel || 'marks');

        // ── Hide / show the settings panel (⌘B); narrow screens start hidden ──
        const setSidebarHidden = (hidden) => {
            app.classList.toggle('sidebar-hidden', hidden);
            try { localStorage.setItem('seeing_sound_sidebar_hidden', hidden ? '1' : '0'); } catch (e) { /* ignore */ }
        };
        this.setSidebarHidden = setSidebarHidden;
        const toggleBtn = document.getElementById('panelToggleBtn');
        if (toggleBtn) toggleBtn.addEventListener('click', () => setSidebarHidden(!app.classList.contains('sidebar-hidden')));
        const showBtn = document.getElementById('sidebarShowBtn');
        if (showBtn) showBtn.addEventListener('click', () => setSidebarHidden(false));
        const narrow = !!(window.matchMedia && window.matchMedia('(max-width: 900px)').matches);
        let hidden = narrow;
        try { if (!narrow && localStorage.getItem('seeing_sound_sidebar_hidden') === '1') hidden = true; } catch (e) { /* ignore */ }
        setSidebarHidden(hidden);
        document.addEventListener('keydown', (e) => {
            if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || (e.key || '').toLowerCase() !== 'b') return;
            if (document.querySelector('.spectrogram-container.expanded')) return;
            e.preventDefault();
            setSidebarHidden(!app.classList.contains('sidebar-hidden'));
        });

        // ── Top bar ─────────────────────────────────────────────────────
        const presetSelect = document.getElementById('presetSelect');
        if (presetSelect) presetSelect.addEventListener('change', () => {
            const name = presetSelect.value;
            if (!name) { this.resetSettings(); return; }
            const p = this._getCustomPresets()[name];
            if (p) { this._applySettingsToUI(p); this._activePresetName = name; this._renderCustomPresets(); }
        });
        const saveBtn = document.getElementById('savePresetBtn');
        if (saveBtn) saveBtn.addEventListener('click', () => {
            const name = (window.prompt('Save the current settings as:', this._activePresetName || '') || '').trim().slice(0, 30);
            if (!name) return;
            this._saveCustomPreset(name);
            this._activePresetName = name;
            this._renderCustomPresets();
            this.showNotification(`Saved “${name}”.`, 'info');
        });
        const delBtn = document.getElementById('deletePresetBtn');
        if (delBtn) delBtn.addEventListener('click', () => {
            const name = this._activePresetName;
            if (!name || !window.confirm(`Delete the preset “${name}”?`)) return;
            this._deleteCustomPreset(name);
            this._activePresetName = null;
            this._renderCustomPresets();
        });
        const simpleBtn = document.getElementById('simpleViewBtn');
        if (simpleBtn) simpleBtn.addEventListener('click', () => {
            location.href = settingsHandoffURL('simple.html', this.settings);
        });
        const resetBtn = document.getElementById('resetBtn');
        if (resetBtn) resetBtn.addEventListener('click', () => this.resetSettings());

        // Start / stop: the round copy on the stage (participant view) follows the top-bar button
        const start = document.getElementById('startButton'), stageStart = document.getElementById('stageStartBtn');
        if (start && stageStart) {
            stageStart.addEventListener('click', () => start.click());
            new MutationObserver(() => stageStart.classList.toggle('active', start.classList.contains('active')))
                .observe(start, { attributes: true, attributeFilter: ['class'] });
        }
        const exitFull = document.getElementById('exitFullBtn');
        if (exitFull) exitFull.addEventListener('click', () => this.setParticipantView && this.setParticipantView(false));

        // Keep the WebGL drawing buffer matched to the stage size
        const container = document.querySelector('.spectrogram-container');
        if (window.ResizeObserver && container) {
            let pending = false;
            new ResizeObserver(() => {
                if (pending) return;
                pending = true;
                requestAnimationFrame(() => { pending = false; this.setupHighDpiCanvas(); });
            }).observe(container);
        }

        // Any control change → refresh relevance, summaries, slider fills
        const panel = document.getElementById('settingsPanel');
        if (panel) {
            const refresh = () => { this.syncRelevance(); this.updateStatusSummary(); };
            panel.addEventListener('input', refresh);
            panel.addEventListener('change', refresh);
        }

        // Layers: Feature Marks (off / mark style) and Spectrogram (off / 2D / 3D)
        document.querySelectorAll('input[name="marks-radio"]').forEach(r =>
            r.addEventListener('change', (e) => this.setLayers({ marks: e.target.value })));
        document.querySelectorAll('input[name="spec-radio"]').forEach(r =>
            r.addEventListener('change', (e) => this.setLayers({ spec: e.target.value })));

        // Tune together: each pinned slider mirrors a control in its own section
        this._pinCopies = [];
        document.querySelectorAll('[data-mirror]').forEach(pin => {
            const src = document.getElementById(pin.dataset.mirror);
            if (!src) return;
            const val = pin.closest('.pin-row')?.querySelector('.pin-val:not([data-summary])');
            const copy = () => {
                pin.min = src.min; pin.max = src.max; pin.step = src.step || 'any';
                pin.value = src.value;
                const t = document.getElementById(src.id + 'Value');
                if (val && t) val.textContent = t.textContent;
            };
            pin.addEventListener('input', () => {
                src.value = pin.value;
                src.dispatchEvent(new Event('input', { bubbles: true }));
                copy();
            });
            this._pinCopies.push(copy);
            copy();
        });

        // dB range bars: drag the filled part to move floor and ceiling together
        document.querySelectorAll('.db-range').forEach(box => this._initRangeDrag(box));

        this.syncPitchStyleUI();
        this.setMapping(this.settings.mapping, { silent: true });
        this.updateStatusSummary();
    }

    /** Back to the settings the page starts with. */
    resetSettings() {
        if (!this._defaults) return;
        this._applySettingsToUI(JSON.parse(JSON.stringify(this._defaults)));
        this._activePresetName = null;
        this._renderCustomPresets();
    }

    /**
     * A dual range (two overlaid range inputs) whose filled part can be
     * dragged to move both ends at once. The inputs keep their own handlers:
     * the ceiling is moved first when going up, the floor first when going down.
     */
    _initRangeDrag(box) {
        const [lo, hi] = box.querySelectorAll('input[type="range"]');
        const bar = box.querySelector('.slider-range');
        if (!lo || !hi || !bar) return;
        let start = null;
        bar.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            bar.setPointerCapture(e.pointerId);
            start = { x: e.clientX, lo: +lo.value, hi: +hi.value, w: box.getBoundingClientRect().width };
        });
        bar.addEventListener('pointermove', (e) => {
            if (!start) return;
            const min = +lo.min, max = +lo.max;
            let d = Math.round((e.clientX - start.x) / start.w * (max - min));
            d = Math.max(min - start.lo, Math.min(max - start.hi, d));
            const order = d >= 0 ? [[hi, start.hi + d], [lo, start.lo + d]] : [[lo, start.lo + d], [hi, start.hi + d]];
            for (const [el, v] of order) {
                el.value = v;
                el.dispatchEvent(new Event('input', { bubbles: true }));
            }
        });
        const end = () => { start = null; };
        bar.addEventListener('pointerup', end);
        bar.addEventListener('pointercancel', end);
    }

    /** Filled part of every slider and dual range (the inputs themselves have no fill). */
    syncSliderFills() {
        document.querySelectorAll('input.slider').forEach(el => {
            const min = +el.min || 0, max = el.max === '' ? 100 : +el.max;
            el.style.setProperty('--fill', `${((+el.value - min) / ((max - min) || 1)) * 100}%`);
        });
        document.querySelectorAll('.dual-slider').forEach(box => {
            const [a, b] = box.querySelectorAll('input[type="range"]');
            const bar = box.querySelector('.slider-range');
            if (!a || !b || !bar) return;
            const min = +a.min || 0, max = a.max === '' ? 100 : +a.max, span = (max - min) || 1;
            const p = (+a.value - min) / span * 100, q = (+b.value - min) / span * 100;
            bar.style.left = `${Math.min(p, q)}%`;
            bar.style.width = `${Math.abs(q - p)}%`;
        });
    }

    /** Current layer state, read from the renderer settings. */
    layerState() {
        const s = this.settings;
        const marks = s.mapping === 'pitch' ? (s.pitchStyle || 'line') : 'off';
        const spec = s.mapping === 'pitch' ? (s.pitchUnderlay ? '2d' : 'off')
            : s.mapping === 'spec3d' ? '3d' : '2d';
        return { marks, spec };
    }

    /**
     * Change one or both layers ({ marks, spec }) and translate the result
     * into the renderer's mapping (see the table at the top of this file).
     */
    setLayers(change) {
        const s = this.settings;
        let { marks, spec } = { ...this.layerState(), ...change };
        if (marks !== 'off' && spec === '3d') {
            // Feature Marks over a 3D surface is not drawn yet: keep the newer choice
            if (change.spec === '3d') {
                marks = 'off';
                this.showNotification('Feature Marks are not drawn over 3D yet; turned them off.', 'info');
            } else {
                spec = '2d';
                this.showNotification('Feature Marks draw over the 2D spectrogram; switched it from 3D to 2D.', 'info');
            }
        }
        if (marks === 'off' && spec === 'off') spec = '2d';   // at least one layer
        if (marks !== 'off') {
            s.pitchStyle = marks;
            s.pitchUnderlay = spec === '2d';
            this.setMapping('pitch');
            this.syncPitchStyleUI();
        } else {
            this.setMapping(spec === '3d' ? 'spec3d' : 'spec2d');
        }
    }

    /**
     * Apply a renderer mapping ('spec2d' | 'spec3d' | 'pitch'): sets viewMode,
     * the layer radios, the axis labels and what applies. opts.silent skips the summary.
     */
    setMapping(mapping, opts = {}) {
        if (mapping === 'spec3d' && !this._webgl3dOK) {
            this.showNotification('3D spectrogram is not supported on this device.', 'error');
            mapping = 'spec2d';
        }
        const s = this.settings;
        s.mapping = mapping;
        s.viewMode = mapping === 'spec3d' ? s.spec3dStyle : '2d';

        const { marks, spec } = this.layerState();
        const setRadio = (name, value) => {
            const el = document.querySelector(`input[name="${name}"][value="${value}"]`);
            if (el) el.checked = true;
        };
        setRadio('marks-radio', marks);
        setRadio('spec-radio', spec);

        const container = document.querySelector('.spectrogram-container');
        if (container) container.classList.toggle('view-3d', mapping === 'spec3d');
        if (mapping !== 'pitch' && this.clearOverlay) this.clearOverlay();
        if (mapping !== 'pitch') {
            for (const id of ['f0Live', 'levelLive']) { const el = document.getElementById(id); if (el) el.textContent = '—'; }
        }
        this.syncRelevance();
        this.updateFrequencyScale();
        this.updateSegmentedControlIndicators();
        if (!opts.silent) this.updateStatusSummary();
        requestAnimationFrame(() => this.updateLabelGutter && this.updateLabelGutter());
    }

    /**
     * Which settings do something in the current combination. A setting that
     * does nothing stays visible, dimmed, with the reason first; nothing
     * appears or disappears. This is the one place these rules live.
     */
    syncRelevance() {
        const s = this.settings;
        const { marks, spec } = this.layerState();
        const layout = TIME_LAYOUTS[s.timeLayout] ? s.timeLayout : 'mirror';
        const marksOn = marks !== 'off', flight = marks === 'flight';
        const sweep = layout === 'edge' && marksOn && !flight && s.pitchTimeMode === 'sweep';
        const layoutName = TIME_LAYOUTS[layout].label;

        const reasons = {
            marksBody: marksOn ? null : 'Feature Marks are off',
            specBody: spec === 'off' ? 'Spectrogram is off'
                : flight ? 'Flight has no time axis, so no spectrogram is drawn under it' : null,
            axisCard: spec === '3d' ? '3D draws frequency along its own axis (range and scale still apply)' : null,
            spec3dField: spec === '3d' ? null : 'Only for Spectrogram 3D',
            lighting3dRow: s.spec3dStyle === 'surface' ? (layout === 'radial' ? 'Off in the Radial layout' : null) : 'Only for the Surface style',
            boostField: spec !== '2d' ? 'Only for the 2D spectrogram'
                : marksOn ? 'Not drawn under Feature Marks' : null,
            softEdgeOption: s.backgroundStyle === 'transparent' ? null : 'Only with the Clear ground',
            pitchShowRawRow: flight ? 'Flight has no time axis' : null,
            pitchColorRow: s.pitchStyle === 'line' ? null : 'Comet styles colour by level (heat)',
            pitchRefMsRow: s.pitchRef === 'moving' ? null : 'Only for Moving average',
            radialShapeField: layout === 'radial' ? null : 'Only for the Radial layout',
            directionField: layout !== 'edge' ? `Not used in ${layoutName}`
                : sweep ? 'A sweep always writes left to right' : null,
            timeModeField: !marksOn ? 'Sweep needs Feature Marks'
                : flight ? 'Flight has no time axis'
                : layout !== 'edge' ? 'Sweep needs the Edge layout' : null,
            sweepTimeRow: sweep ? null : 'Only when sweeping',
            speedField: sweep ? 'A sweep uses Sweep time instead' : null,
            persistenceField: spec === '3d' && !marksOn && s.spec3dFade === 'distance'
                ? '3D fades by distance (Layers › Spectrogram › 3D)' : null,
        };
        // the shared axis card only gets a note, it stays usable
        for (const [id, why] of Object.entries(reasons)) {
            const el = document.getElementById(id);
            if (!el) continue;
            const note = id === 'axisCard';
            el.classList.toggle('is-na', !!why && !note);
            let tag = el.querySelector(':scope > .why');
            if (why) {
                if (!tag) {
                    tag = document.createElement('span'); tag.className = 'why';
                    const head = el.querySelector(':scope > .card-head');
                    if (head) head.after(tag); else el.prepend(tag);   // first, so it is seen before the dimmed controls
                }
                tag.textContent = why;
            } else if (tag) tag.remove();
        }

        const spec3d = document.getElementById('spec-3d');
        if (spec3d) spec3d.title = marksOn ? 'Choosing 3D turns Feature Marks off (not combined yet)' : '';
        const combo = document.getElementById('layerComboHint');
        if (combo) combo.textContent = marksOn
            ? (spec === '2d' ? 'Feature Marks over the 2D spectrogram, both on the shared frequency axis.' : 'Feature Marks on their own.')
            : (spec === '3d' ? '3D spectrogram. Feature Marks over 3D are not drawn yet.' : '2D spectrogram on its own.');

        document.querySelectorAll('.lyr[data-layer]').forEach(b =>
            b.classList.toggle('is-on', b.dataset.layer === 'marks' ? marksOn : spec !== 'off'));

        const lhint = document.getElementById('timeLayoutHint');
        if (lhint) lhint.textContent = TIME_LAYOUTS[layout].hint;
        const shint = document.getElementById('radialShapeHint');
        if (shint) shint.textContent = (RADIAL_SHAPES[s.radialShape] || RADIAL_SHAPES.half).hint;
        const mhint = document.getElementById('timeModeHint');
        if (mhint) mhint.textContent = 'Scroll moves the history across the screen. Sweep keeps the screen still, like a heart monitor, and writes left to right, wrapping round.';
        const container = document.querySelector('.spectrogram-container');
        if (container) container.classList.toggle('layout-radial', layout === 'radial');
    }

    /** Kept for callers from before syncRelevance existed. */
    syncTimeModeUI() { this.syncRelevance(); }

    /** Switch the time layout (where "now" sits on the canvas). */
    setTimeLayout(name) {
        if (name === 'head') name = 'edge';   // Centre was folded into Edge (now one third in)
        if (!TIME_LAYOUTS[name]) name = 'mirror';
        this.settings.timeLayout = name;
        const radio = document.querySelector(`input[name="timelayout-radio"][value="${name}"]`);
        if (radio) radio.checked = true;
        if (this._pitch) this._pitch.sparks.length = 0;
        // the Front 3D camera aims at the centre in the centred layouts
        if (this.settings.spec3dCamera === 'front' && this.applyCameraPreset) this.applyCameraPreset('front');
        this.syncRelevance();
        this.updateSegmentedControlIndicators();
        this.updateStatusSummary();
        requestAnimationFrame(() => this.updateLabelGutter && this.updateLabelGutter());
    }

    /** Radial layout shape: 'half' (sunrise) or 'full' (circle). */
    setRadialShape(shape) {
        if (!RADIAL_SHAPES[shape]) shape = 'half';
        this.settings.radialShape = shape;
        const radio = document.querySelector(`input[name="radialshape-radio"][value="${shape}"]`);
        if (radio) radio.checked = true;
        if (this._pitch) this._pitch.sparks.length = 0;
        if (this.settings.spec3dCamera === 'front' && this.applyCameraPreset) this.applyCameraPreset('front');
        this.syncRelevance();
        this.updateSegmentedControlIndicators();
        this.updateStatusSummary();
    }

    updateStatusSummary() {
        const s = this.settings;
        const container = document.querySelector('.spectrogram-container');
        if (container) container.dataset.ground = s.backgroundStyle;

        const rep = this.representation();
        const ax = this.spectralAxis();
        const S = freqScale(ax.scale);
        const kHz = (v) => v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : `${Math.round(v)}`;
        const fmtDb = (v) => `${v < 0 ? '−' : ''}${Math.abs(v)}`;
        const dbRange = `${fmtDb(s.minDb)}…${fmtDb(s.maxDb)} dB`;
        const colormap = COLORMAP_NAMES[s.colormap] || s.colormap;
        const { marks, spec } = this.layerState();
        const layout = TIME_LAYOUTS[s.timeLayout] ? s.timeLayout : 'mirror';
        const sweep = layout === 'edge' && marks !== 'off' && marks !== 'flight' && s.pitchTimeMode === 'sweep';
        const persist = persistenceSeconds(s.trailLength).toFixed(1);
        const axis = `${S.short || S.label} ${kHz(ax.lo)}–${kHz(ax.hi)} Hz`;
        const layoutLabel = TIME_LAYOUTS[layout].label + (layout === 'radial' ? ` (${(RADIAL_SHAPES[s.radialShape] || RADIAL_SHAPES.half).label.toLowerCase()})` : '');
        const time = `${layoutLabel} · ` + (sweep ? `sweep ${(+s.pitchSweepS).toFixed(1)} s`
            : `${s.scrollSpeed}${layout === 'edge' ? (s.scrollDirection === 'right' ? ' →' : ' ←') : ''}`) + ` · ${persist} s`;

        const summaries = {
            marksRow: marks === 'off' ? 'off' : `${MARK_NAMES[marks]} · f₀, dB`,
            specRow: spec === 'off' ? 'off' : `${spec.toUpperCase()} · ${colormap}`,
            axisShort: `shared axis · ${axis}`,
            dbShort: `${fmtDb(s.minDb)}…${fmtDb(s.maxDb)}`,
        };
        document.querySelectorAll('[data-summary]').forEach(el => { el.textContent = summaries[el.dataset.summary] ?? ''; });

        const sHint = document.getElementById('scaleHint');
        if (sHint) sHint.textContent = S.hint;
        const dr = document.getElementById('dbRangeValue');
        if (dr) dr.textContent = `${fmtDb(s.minDb)} … ${fmtDb(s.maxDb)} dB`;
        const dyn = document.getElementById('dynRangeValue');
        if (dyn) dyn.textContent = `${s.maxDb - s.minDb} dB`;
        const loud = document.getElementById('pitchLoudRangeDbValue');
        if (loud) loud.textContent = `voicing … +${Math.round(s.pitchLoudRangeDb || 40)} dB`;

        (this._pinCopies || []).forEach(c => c());
        this.syncSliderFills();

        // Status line on the canvas: 1 analyse · 2 layers · 3 layout
        const strip = document.getElementById('statusStrip');
        if (!strip) return;
        const layers = [
            marks !== 'off' && `Feature Marks ${MARK_NAMES[marks]} (k ${(+s.pitchK).toFixed(2)})`,
            spec !== 'off' && marks !== 'flight' && `Spectrogram ${spec.toUpperCase()} ${dbRange} ${colormap}`,
        ].filter(Boolean).join(' over ') + ` · ${axis}`;
        const parts = [
            `${rep.label} ${Math.round(s.windowMs)} ms · f₀ YIN ${(+s.pitchThreshold).toFixed(2)}`,
            layers + (s.noiseThreshold > 0 ? ` · thr ${s.noiseThreshold}%` : ''),
            `${time} · ${GROUND_NAMES[s.backgroundStyle] || s.backgroundStyle}` + (this._activePresetName ? ` · “${this._activePresetName}”` : ''),
        ];
        strip.replaceChildren(...parts.map((text, i) => {
            const span = document.createElement('span');
            const b = document.createElement('b');
            b.textContent = String(i + 1);
            span.append(b, text);
            return span;
        }));
    }
}

mixin(SeeingSound, LayoutMethods);
