// User interface.
(function () {
  'use strict';
  const { units, engine, storage, sheet } = CB;
  const IN = engine.IN;
  const esc = sheet.esc;
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

  let prefs = storage.loadPrefs();
  let speciesList = storage.loadSpecies();
  // Add woods that joined the starting list since this browser last saved it.
  if ((prefs.speciesVersion || 1) < 2) {
    const missing = CB.species.defaults().filter((x) => !speciesList.some((y) => y.id === x.id));
    if (missing.length) {
      speciesList = speciesList.concat(missing);
      storage.saveSpecies(speciesList);
    }
    prefs.speciesVersion = 2;
    storage.savePrefs(prefs);
  }
  // Zebrawood gained its dark stripes.
  if ((prefs.speciesVersion || 1) < 3) {
    const z = speciesList.find((x) => x.id === 'sp_zebrawood');
    if (z && !z.streak && z.color.toLowerCase() === '#c9a46c') {
      const def = CB.species.defaults().find((x) => x.id === 'sp_zebrawood');
      z.color = def.color;
      z.streak = def.streak;
      storage.saveSpecies(speciesList);
    }
    prefs.speciesVersion = 3;
    storage.savePrefs(prefs);
  }
  let design = storage.loadCurrent() || freshDesign('My first board');
  let result = null;
  let selected = null;
  let undo = [];
  let redo = [];
  let lastSaved = savedSnapshotFor(design);
  let pristine = null; // a new board nobody has changed yet

  function freshDesign(name) {
    return engine.normalizeDesign({ ...engine.newDesign(name), settings: { ...engine.DEFAULT_SETTINGS, ...(prefs.defaults || {}) } });
  }
  function snapshot(d = design) {
    const { savedAt, ...rest } = d;
    return JSON.stringify(rest);
  }
  function savedSnapshotFor(d) {
    return storage.listDesigns().some((x) => x.id === d.id) ? snapshot(storage.loadDesign(d.id)) : null;
  }

  // ---------- formatting and inputs ----------
  const fmt = (mm, unit = true) => units.format(mm, prefs, unit);
  const unitLabel = () => (prefs.units === 'mm' ? 'mm' : 'in');

  function lenInput(key, value, opts = {}) {
    const v = value == null || Number.isNaN(value) ? '' : fmt(value, false);
    return `<div class="inp"><input type="text" inputmode="decimal" data-len="${key}" value="${esc(v)}" placeholder="${esc(opts.placeholder || '')}" aria-label="${esc(opts.label || key)}" /><span>${unitLabel()}</span></div>`;
  }
  function numInput(key, value, opts = {}) {
    return `<div class="inp"><input type="number" data-num="${key}" value="${value}" min="${opts.min ?? 1}" max="${opts.max ?? 99}" step="${opts.step ?? 1}" aria-label="${esc(opts.label || key)}" />${opts.suffix ? `<span>${opts.suffix}</span>` : ''}</div>`;
  }
  function field(label, control, help) {
    return `<div class="field"><label>${label}${help ? `<small>${help}</small>` : ''}</label>${control}</div>`;
  }
  function speciesSelect(key, value) {
    const sp = CB.species.byId(speciesList, value);
    return `<div class="sp-select"><i class="sw" style="background:${sp.color}"></i><select data-sp="${key}" aria-label="Species">${speciesList
      .map((s) => `<option value="${s.id}"${s.id === value ? ' selected' : ''}>${esc(s.name)}</option>`)
      .join('')}${speciesList.some((s) => s.id === value) ? '' : `<option value="${esc(value)}" selected>Unknown species</option>`}</select></div>`;
  }

  // ---------- changes, undo, autosave ----------
  function commit(fn) {
    const before = snapshot();
    fn(design);
    design = engine.normalizeDesign({ ...design, savedAt: design.savedAt });
    if (snapshot() !== before) {
      undo.push(before);
      if (undo.length > 200) undo.shift();
      redo = [];
    }
    update();
  }
  function restoreSnap(s) {
    const savedAt = design.savedAt;
    design = engine.normalizeDesign(JSON.parse(s));
    design.savedAt = savedAt;
    if (selected && !refStrip(selected)) selected = null;
    update();
  }
  function doUndo() {
    if (!undo.length) return;
    redo.push(snapshot());
    restoreSnap(undo.pop());
  }
  function doRedo() {
    if (!redo.length) return;
    undo.push(snapshot());
    restoreSnap(redo.pop());
  }

  function update() {
    result = engine.compute(design, speciesList);
    if (selected && !refStrip(selected)) selected = null;
    renderLeft();
    renderRight();
    renderPicker();
    const at = arrangeTargets();
    preview.marks = arrange.axis ? { lines: new Set(at.lines), targets: new Set(at.targets) } : null;
    preview.noHover = !!arrange.axis;
    if (arrange.axis) preview.hover = null;
    preview.set(result, speciesList, selected);
    renderArrange();
    $('#dims').textContent = `${fmt(result.board.width)} × ${fmt(result.board.length)} × ${fmt(result.board.thickness)}`;
    $('#designName').value = design.name;
    $$('.units button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.units === prefs.units)));
    $('#btnUndo').disabled = !undo.length;
    $('#btnRedo').disabled = !redo.length;
    const s = snapshot();
    $('#saveState').textContent = lastSaved === null ? 'Not saved yet' : lastSaved === s ? 'Saved' : 'Unsaved changes';
    storage.saveCurrent(design);
    document.title = `${design.name} · Cutting Board Designer`;
    if (paint.on) renderPaint();
  }

  // ---------- strips ----------
  function stripsOf(ctx) {
    if (ctx === 'main') return design.strips;
    const p = design.panels.find((x) => x.id === ctx);
    return p ? p.strips : [];
  }
  function refStrip(ref) {
    if (!ref) return null;
    if (ref.tile != null) return engine.isTile(design.pattern) ? design.tile.woods[ref.tile] || null : null;
    if (ref.strip != null) return design.strips[ref.strip] || null;
    const p = design.panels.find((x) => x.id === ref.panel);
    return p ? p.strips[ref.index] || null : null;
  }
  function refOf(ctx, i) {
    return ctx === 'main' ? { strip: i } : { panel: ctx, index: i };
  }
  function resize(list, n) {
    while (list.length < n) {
      const prev = list[list.length - 2] || list[list.length - 1] || { width: IN, species: 'sp_maple' };
      list.push({ width: list[list.length - 1] ? list[list.length - 1].width : IN, species: prev.species });
    }
    list.length = n;
  }

  function stripsHtml(ctx, strips) {
    const sel = selected && CB.preview.sameRef;
    const rows = strips
      .map((s, i) => {
        const isSel = sel && CB.preview.sameRef(selected, refOf(ctx, i));
        return `<div class="strip-row${isSel ? ' sel' : ''}">
          <span class="n">${i + 1}</span>
          ${speciesSelect(`${ctx}:${i}`, s.species)}
          ${lenInput(`strip:${ctx}:${i}`, s.width, { label: `Strip ${i + 1} width` })}
          <span class="tags" title="${s.rot ? `Turned ${s.rot}°` : ''}${s.rot && s.flip ? ', ' : ''}${s.flip ? 'flipped end for end' : ''}">${s.rot ? `↻${s.rot}` : ''}${s.flip ? '⇄' : ''}</span>
          <button class="x" data-act="delStrip" data-ctx="${ctx}" data-i="${i}" title="Remove strip" aria-label="Remove strip ${i + 1}"${strips.length < 2 ? ' disabled' : ''}>✕</button>
        </div>`;
      })
      .join('');
    const opts = speciesList.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
    const [a, b] = [strips[0] ? strips[0].species : speciesList[0].id, (strips.find((s) => s.species !== strips[0].species) || strips[1] || strips[0] || {}).species];
    const optsSel = (v) => speciesList.map((s) => `<option value="${s.id}"${s.id === v ? ' selected' : ''}>${esc(s.name)}</option>`).join('');
    return `<div class="strip-list">${rows}</div>
      <div class="row-actions">
        <button class="small" data-act="addStrip" data-ctx="${ctx}">+ Strip</button>
        <button class="small" data-act="reverse" data-ctx="${ctx}">Reverse</button>
        <button class="small" data-act="mirror" data-ctx="${ctx}">Mirror</button>
      </div>
      <div class="fill">Alternate
        <select class="plain" data-fill-a="${ctx}">${optsSel(a)}</select> and
        <select class="plain" data-fill-b="${ctx}">${optsSel(b)}</select>
        <button class="small" data-act="alternate" data-ctx="${ctx}">Apply</button>
      </div>`;
  }

  // ---------- left panel ----------
  function patternIcon(p) {
    if (engine.isTile(p)) {
      const sq3 = Math.sqrt(3);
      const sz = 6;
      const f = sz * sq3;
      let out = '';
      for (let r = -1; r < 5; r++)
        for (let c = -1; c < 5; c++) {
          const cx = c * f + (r % 2 ? f / 2 : 0);
          const cy = r * sz * 1.5;
          const H = [0, 1, 2, 3, 4, 5].map((k) => {
            const a = ((-90 + 60 * k) * Math.PI) / 180;
            return [cx + sz * Math.cos(a), cy + sz * Math.sin(a)];
          });
          const pts = (list) => list.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
          if (p === 'cubes') {
            const C = [cx, cy];
            out += `<polygon points="${pts([C, H[5], H[0], H[1]])}" fill="#ead9b8"/><polygon points="${pts([C, H[3], H[4], H[5]])}" fill="#4b3428"/><polygon points="${pts([C, H[1], H[2], H[3]])}" fill="#a8603c"/>`;
          } else {
            const q = c - Math.floor(r / 2);
            const fill = ['#ead9b8', '#4b3428', '#a8603c'][(((q - r) % 3) + 3) % 3];
            out += `<polygon points="${pts(H)}" fill="${fill}" stroke="#00000033" stroke-width="0.4"/>`;
          }
        }
      return `<svg viewBox="0 0 42 28" aria-hidden="true"><clipPath id="c${p}"><rect width="42" height="28"/></clipPath><g clip-path="url(#c${p})">${out}</g></svg>`;
    }
    const c = ['#ead9b8', '#4b3428'];
    let cells = '';
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 6; k++) {
        let fill;
        let x = k * 7;
        let w = 7;
        let h = 7;
        let y = r * 7;
        if (p === 'stripes') fill = c[k % 2];
        else if (p === 'checker') fill = c[(k + r) % 2];
        else if (p === 'brick') {
          fill = c[k % 2];
          if (r % 2) x += 3.5;
        } else {
          fill = r % 3 === 2 ? ['#a8603c', '#ead9b8'][k % 2] : c[k % 2];
          h = r % 3 === 2 ? 4 : 7;
          y = [0, 7, 14, 18][r];
        }
        cells += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
      }
    return `<svg viewBox="0 0 42 28" aria-hidden="true"><clipPath id="c${p}"><rect width="42" height="${p === 'plaid' ? 25 : 28}"/></clipPath><g clip-path="url(#c${p})">${cells}</g></svg>`;
  }

  // ---------- board from a size and your stock ----------
  let fineOpen = false;
  const goalStep = () => (prefs.units === 'mm' ? 1 : IN / 16);
  // The size you're after and the wood you have. Before you set one, it's
  // read off the current board.
  function goalOf(d) {
    if (d.goal) return d.goal;
    const r = d === design ? result : engine.compute(d, speciesList);
    const st = Math.round(goalStep() * 1e6) / 1e6;
    const round = (v) => Math.round(v / st) * st;
    return {
      width: round(r.board.width),
      length: round(r.board.length),
      stockT: d.rowDepth + d.settings.panelPlane,
      stockW: Math.max(...d.strips.map((x) => x.width)),
      pick: 'asis',
    };
  }
  function goalOptions(d) {
    return engine.stockOptions(d, speciesList, { ...goalOf(d), step: goalStep() });
  }
  function applyGoal(d, kind) {
    const opts = goalOptions(d);
    const o = opts.find((x) => x.kind === kind) || opts.find((x) => x.kind === (d.goal || {}).pick) || opts[0];
    if (!o) return;
    d.strips = o.design.strips;
    d.rows = o.design.rows;
    d.rowDepth = o.design.rowDepth;
    d.goal = o.design.goal;
  }
  const sameLayout = (a, b) =>
    a.rows === b.rows && Math.abs(a.rowDepth - b.rowDepth) < 1e-6 && a.strips.length === b.strips.length && a.strips.every((s, i) => Math.abs(s.width - b.strips[i].width) < 1e-6);

  // The headline: how many sticks, and how big, before the first crosscut.
  function needHtml() {
    const S = result.settings;
    return `<div class="need">${sheet
      .needList(result)
      .map(
        (n) => `<p class="need-head">You need <b>${n.count} pieces</b>, each</p>
          <p class="need-size">${fmt(n.thickness)} × ${n.widths.map((w) => fmt(w)).join(' / ')} × ${fmt(n.length)}</p>
          ${n.parts.length > 1 ? `<p class="need-cut">Cut each into ${n.parts.map((q) => `${fmt(q.length)} (panel ${esc(q.panel)})`).join(' + ')}.</p>` : ''}
          <small>${Object.entries(n.species).map(([k, c]) => `${c} ${esc(k)}`).join(', ')}. ${result.panels.map((p) => `${result.panels.length > 1 ? `Panel ${esc(p.name)}: ` : ''}${p.slices} slices of ${fmt(p.sliceLength)}`).join('; ')}, ${fmt(S.kerfCross)} kerf each, ${fmt(S.endTrim)} to square each end.</small>`
      )
      .join('')}</div>`;
  }

  function goalHtml(d, uniform, widths) {
    const g = goalOf(d);
    const opts = goalOptions(d);
    const titles = { asis: 'Use your sticks as they are', square: 'Square pieces', exact: 'Closest to your size' };
    const cards = opts
      .map((o) => {
        const r = engine.compute(engine.normalizeDesign(o.design), speciesList);
        const using = sameLayout(d, o.design);
        const how =
          o.kind === 'asis'
            ? `No ripping or planing: glue, crosscut, glue. ${o.n} strips × ${o.rows} rows.`
            : o.kind === 'square'
            ? `Rip to ${fmt(o.stripWidth)}. ${o.n} × ${o.rows} squares.`
            : `Rip to ${fmt(o.stripWidth)}, plane to ${fmt(o.rowDepth)}. ${o.n} strips × ${o.rows} rows.`;
        const stick = r.panels.map((p) => `${p.strips.length} sticks × ${fmt(p.length)}`).join(' + ');
        return `<button type="button" class="goal-card${using ? ' on' : ''}" data-goal-pick="${o.kind}" aria-pressed="${using}">
          <span class="goal-top"><b>${titles[o.kind]}</b>${using ? '<em>using</em>' : ''}</span>
          <span class="goal-size">${fmt(o.board.width)} × ${fmt(o.board.length)}</span>
          <small>${how}<br>Start with ${stick}</small>
        </button>`;
      })
      .join('');
    return `<h3 class="sub">The board you want</h3>
      ${field('Width', lenInput('goal:width', g.width), 'Across the strips')}
      ${field('Length', lenInput('goal:length', g.length), 'Along the board')}
      ${field('Thickness', lenInput('thickness', d.thickness), 'Finished, after flattening')}
      <h3 class="sub">The wood you have</h3>
      ${field('Stock thickness', lenInput('goal:stockT', g.stockT), 'As it is now')}
      ${field('Stock width', lenInput('goal:stockW', g.stockW), 'Same as thickness for square sticks')}
      ${needHtml()}
      <h3 class="sub">Ways to make it <span class="muted">${fmt(d.settings.kerfCross)} kerf included</span></h3>
      <div class="goal-list">${cards || '<p class="warn">Enter a size and your stock.</p>'}</div>
      <details class="fine" data-fine${fineOpen ? ' open' : ''}><summary>Fine-tune strips and rows</summary>
        ${field('Strips', numInput('stripCount', d.strips.length, { max: 60 }), 'Columns across the width')}
        ${field('Strip width', lenInput('stripWidthAll', uniform ? widths[0] : NaN, { placeholder: 'mixed' }), 'Sets every strip')}
        ${field('Rows', numInput('rows', d.rows, { max: 80 }), 'Slices along the length')}
        ${field('Row depth', lenInput('rowDepth', d.rowDepth), 'The strip panel’s thickness')}
      </details>`;
  }

  function renderLeft() {
    const el = $('#leftPanel');
    const focus = document.activeElement && el.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    const d = design;
    const S = d.settings;
    const plaid = d.pattern === 'plaid';
    const widths = d.strips.map((s) => s.width);
    const uniform = widths.every((w) => Math.abs(w - widths[0]) < 1e-6);

    let html = `<section class="section"><h2>Pattern <button class="small" data-act="stock">Stock designs</button></h2>
      <div class="patterns">${Object.entries(engine.PATTERNS)
        .map(([k, p]) => `<button data-pattern="${k}" aria-pressed="${d.pattern === k}">${patternIcon(k)}${esc(p.label)}</button>`)
        .join('')}</div>
      <p class="blurb">${esc(engine.PATTERNS[d.pattern].blurb)}</p></section>`;

    const tile = engine.isTile(d.pattern);
    html += `<section class="section"><h2>Board ${plaid ? '<button class="small" data-act="fit">Fit to a size</button>' : ''}</h2>
      ${tile || plaid ? field('Thickness', lenInput('thickness', d.thickness), 'Finished, after flattening') : ''}`;
    if (tile) {
      const T = d.tile;
      const cubes = d.pattern === 'cubes';
      html += `${field('Width', lenInput('tile:width', T.width), 'Finished, after trimming')}
        ${field('Length', lenInput('tile:length', T.length))}
        ${field(cubes ? 'Diamond side' : 'Hexagon side', lenInput('tile:size', T.size), cubes ? 'Also the size of each cube' : `Across the flats: ${fmt(T.size * Math.sqrt(3))}`)}
        ${field('Boards from one log', numInput('tile:boards', T.boards, { max: 20 }), 'Slices cut from the glued log')}`;
    } else if (!plaid) {
      html += goalHtml(d, uniform, widths);
      if (d.pattern === 'stripes') {
        html += `<label class="check"><input type="checkbox" data-row-turn${d.rowTurn ? ' checked' : ''}/> Turn every other row end for end</label>`;
      }
      if (d.pattern === 'brick') {
        const opts = [0.25, 1 / 3, 0.5, 2 / 3, 0.75];
        const labels = ['1/4', '1/3', '1/2', '2/3', '3/4'];
        html += field(
          'Brick shift',
          `<div class="inp"><select data-brick-shift>${opts
            .map((o, i) => `<option value="${o}"${Math.abs(o - d.brickShift) < 0.01 ? ' selected' : ''}>${labels[i]} strip</option>`)
            .join('')}</select></div>`,
          'Part of the widest strip that every other row slides'
        );
        html += `<label class="check"><input type="checkbox" data-brick-flip${d.brickFlip ? ' checked' : ''}/> Also flip the shifted rows end for end</label>`;
      }
    }
    html += field(
      'Grain',
      `<div class="inp"><select data-grain><option value="matched"${d.grain !== 'random' ? ' selected' : ''}>Matched</option><option value="random"${d.grain === 'random' ? ' selected' : ''}>Random</option></select></div>`,
      'Matched: every stick faces the same way'
    );
    // Rows that were painted or turned differently are cut from their own
    // panel. Say which, so a second panel never comes as a surprise.
    const pt = engine.paintOf(d);
    if (!tile && !plaid && pt.any && result.panels.length > 1) {
      const by = {};
      result.rows.forEach((r, i) => (by[r.name] = by[r.name] || []).push(i + 1));
      const extra = Object.entries(by).filter(([name]) => /\d$/.test(name));
      if (extra.length) {
        html += `<div class="readout note-panels">${extra
          .map(([name, list]) => `Row${list.length > 1 ? 's' : ''} ${list.join(', ')} ${list.length > 1 ? 'have' : 'has'} painted or turned pieces, so ${list.length > 1 ? 'they are' : 'it is'} glued up as a second panel, <b>${esc(name)}</b>.`)
          .join(' ')} It uses the same sticks: cut each one in two before glue-up 1.
          <button class="small" data-act="clearPaint">Undo painting and turns</button></div>`;
      }
    }
    const sticks = tile ? '' : result.panels.map((p) => `${result.panels.length > 1 ? `${esc(p.name)}: ` : ''}${p.strips.length} sticks × <b>${fmt(p.length)}</b> long`).join('<br>');
    html += `<div class="readout">Finished board: <b>${fmt(result.board.width)} × ${fmt(result.board.length)} × ${fmt(result.board.thickness)}</b>${sticks ? `<br><span class="muted">Start with</span> ${sticks}` : ''}</div></section>`;

    if (tile) {
      const T = d.tile;
      const cubes = d.pattern === 'cubes';
      const n = cubes ? 3 : T.arrange === 'three' ? 3 : T.arrange === 'rows' ? 2 : 1;
      const names = cubes ? ['Top faces', 'Left faces', 'Right faces'] : ['Wood 1', 'Wood 2', 'Wood 3'];
      html += `<section class="section"><h2>Woods</h2>
        ${cubes ? '' : field('Arrangement', `<div class="inp"><select data-tile-arrange>
          <option value="three"${T.arrange === 'three' ? ' selected' : ''}>Three woods, no two alike touching</option>
          <option value="rows"${T.arrange === 'rows' ? ' selected' : ''}>Two woods, alternating rows</option>
          <option value="single"${T.arrange === 'single' ? ' selected' : ''}>One wood</option></select></div>`)}
        ${T.woods.slice(0, n).map((w, i) => field(names[i], speciesSelect(`tile:${i}`, w.species))).join('')}
        ${cubes ? '' : `${field('Border on each hexagon', lenInput('tile:border', T.border, { placeholder: '0' }), T.border > 0 ? `Lines between hexagons are ${fmt(T.border * 2)}` : '0 for none, or try 1/8"')}
          ${T.border > 0 ? field('Border wood', speciesSelect('tile:3', T.woods[3].species)) : ''}`}
        <p class="blurb">${cubes ? 'Light on top and darker on the sides makes the cubes pop. Tap a piece in the preview to change its wood.' : 'Tap a hexagon in the preview to change that wood everywhere.'}</p>
      </section>`;
    } else if (!plaid) {
      html += `<section class="section"><h2>Strips <span class="muted">left to right</span></h2>${stripsHtml('main', d.strips)}<p class="blurb">To turn or flip pieces, use <b>Rows</b> and <b>Columns</b> on the board.</p></section>`;
    } else {
      html += `<section class="section"><h2>Panels <button class="small" data-act="addPanel">+ Panel</button></h2>
        ${d.panels
          .map(
            (p) => `<div class="panel-card">
            <h3><span>Panel <input class="plain" style="width:52px" data-panel-name="${p.id}" value="${esc(p.name)}" aria-label="Panel name"/></span>
              <button class="x" data-act="delPanel" data-panel="${p.id}" title="Delete panel"${d.panels.length < 2 ? ' disabled' : ''}>✕</button></h3>
            ${field('Row depth', lenInput(`panelT:${p.id}`, p.thickness), 'This panel’s thickness')}
            ${stripsHtml(p.id, p.strips)}
          </div>`
          )
          .join('')}
      </section>
      <section class="section"><h2>Row order <span class="muted">top to bottom</span></h2>
        <div class="rowplan">${d.rowPlan
          .map(
            (r, i) => `<div class="r"><b>${i + 1}</b>
            <select data-row-panel="${i}" aria-label="Row ${i + 1} panel">${d.panels.map((p) => `<option value="${p.id}"${p.id === r.panel ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
            <label title="Flip end for end"><input type="checkbox" data-row-flip="${i}"${r.flip ? ' checked' : ''}/>flip</label>
            <button class="x" data-act="delRow" data-i="${i}" aria-label="Remove row"${d.rowPlan.length < 2 ? ' disabled' : ''}>✕</button></div>`
          )
          .join('')}</div>
        <div class="row-actions">
          <button class="small" data-act="addRow">+ Row</button>
          <button class="small" data-act="flipAlt">Flip every other row</button>
        </div>
        <div class="fill">Quick order <input class="plain" style="width:120px" data-row-text placeholder="e.g. AABAAB" value="${esc(d.rowPlan.map((r) => (d.panels.find((p) => p.id === r.panel) || {}).name || '?').join(''))}"/>
          <button class="small" data-act="rowText">Apply</button></div>
      </section>`;
    }

    const A = d.accent;
    const usedSp = [...new Set((plaid ? d.panels.flatMap((p) => p.strips) : d.strips).map((x) => x.species))];
    const spOpt = (v, list) => list.map((id) => `<option value="${id}"${id === v ? ' selected' : ''}>${esc(CB.species.byId(speciesList, id).name)}</option>`).join('');
    if (!tile) html += `<section class="section"><h2>Angled accent</h2>
      <label class="check"><input type="checkbox" data-acc="enabled"${A.enabled ? ' checked' : ''}/> Glue a thin accent line across each square</label>
      ${
        A.enabled
          ? `${field('Accent wood', `<div class="inp"><select data-acc="species"><option value="contrast"${A.species === 'contrast' ? ' selected' : ''}>Contrasting wood</option>${spOpt(A.species, speciesList.map((x) => x.id))}</select></div>`)}
        ${field('Accent thickness', lenInput('acc:thickness', A.thickness), 'Same as the kerf keeps sizes unchanged')}
        ${field('Angle', numInput('acc:angle', A.angle, { min: 10, max: 80, suffix: '\u00b0' }), 'From the board\u2019s width')}
        ${field('Off centre', numInput('acc:offset', Math.round(A.offset * 100), { min: -45, max: 45, suffix: '%' }), 'Of the strip width; 0 is centred')}
        ${field('Squares', `<div class="inp"><select data-acc="on"><option value="all"${A.on === 'all' ? ' selected' : ''}>All</option>${spOpt(A.on, usedSp)}</select></div>`, 'Which wood gets a line')}
        ${field('Direction', `<div class="inp"><select data-acc="alternate"><option value="0"${!A.alternate ? ' selected' : ''}>All the same</option><option value="1"${A.alternate ? ' selected' : ''}>Alternate strips</option></select></div>`)}
        <p class="blurb">Each stick is ripped lengthwise at this angle and glued back together with the accent between, before glue-up 1.</p>`
          : ''
      }
    </section>`;

    const X = d.details;
    const bevels = prefs.units === 'mm' ? [0, 3, 6, 10, 13, 19, 25] : [0, 1 / 8, 1 / 4, 3 / 8, 1 / 2, 3 / 4, 1].map((x) => x * IN);
    if (X.bevel && !bevels.some((b) => Math.abs(b - X.bevel) < 0.01)) bevels.push(X.bevel);
    html += `<section class="section"><h2>Edges and handles <span class="muted">look only</span></h2>
      <label class="check"><input type="checkbox" data-det="groove"${X.groove ? ' checked' : ''}/> Juice groove</label>
      ${X.groove ? `${field('Groove from edge', lenInput('det:grooveInset', X.grooveInset))}${field('Groove width', lenInput('det:grooveWidth', X.grooveWidth))}` : ''}
      ${field('Bevel', `<div class="inp"><select data-det="bevel">${bevels
        .sort((a, b) => a - b)
        .map((b) => `<option value="${b}"${Math.abs(b - X.bevel) < 0.01 ? ' selected' : ''}>${b ? fmt(b) : 'None'}</option>`)
        .join('')}</select></div>`, '45\u00b0 on the top edges')}
      ${field('Hand holds', `<div class="inp"><select data-det="handles">
        <option value="none"${X.handles === 'none' ? ' selected' : ''}>None</option>
        <option value="grips"${X.handles === 'grips' ? ' selected' : ''}>Finger grips under the ends</option>
        <option value="holes"${X.handles === 'holes' ? ' selected' : ''}>Hand holes through the ends</option></select></div>`)}
    </section>`;

    html += `<details class="section" ${prefs.allowOpen ? 'open' : ''} data-allow><summary>Your tools, kerf and allowances</summary>
      ${field('Jointer width', lenInput('set:jointerWidth', S.jointerWidth), 'Widest board it takes. 0 to ignore')}
      ${field('Planer width', lenInput('set:planerWidth', S.planerWidth), 'Widest panel it takes. 0 to ignore')}
      ${field('Rip kerf', lenInput('set:kerfRip', S.kerfRip), 'Blade width for ripping strips')}
      ${field('Crosscut kerf', lenInput('set:kerfCross', S.kerfCross), 'Blade width for the final crosscuts')}
      ${field('Flattening', lenInput('set:flatten', S.flatten), 'Added to each slice’s length')}
      ${field('Panel planing', lenInput('set:panelPlane', S.panelPlane), 'Extra stock thickness')}
      ${field('End trim', lenInput('set:endTrim', S.endTrim), 'Squaring each panel’s ends')}
      ${field('Edge trim', lenInput('set:edgeTrim', S.edgeTrim), 'Per long edge of the board')}
      ${field('Waste factor', numInput('set:waste', S.waste, { min: 0, max: 100, suffix: '%' }), 'Added to lumber to buy')}
      ${field('Round inches to', `<div class="inp"><select data-precision><option value="16"${prefs.precision === 16 ? ' selected' : ''}>1/16"</option><option value="32"${prefs.precision === 32 ? ' selected' : ''}>1/32"</option></select></div>`)}
      <div class="row-actions">
        <button class="small" data-act="saveDefaults">Use these for new boards</button>
        <button class="small" data-act="resetDefaults">Reset to standard</button>
      </div>
    </details>`;

    el.innerHTML = html;
    if (focus) {
      const f = $(focus, el);
      if (f) {
        f.focus();
        if (f.select && f.type === 'text') f.select();
      }
    }
  }

  function focusKey(node) {
    for (const a of node.getAttributeNames()) if (a.startsWith('data-')) return `[${a}="${CSS.escape(node.getAttribute(a))}"]`;
    return null;
  }

  // ---------- right panel ----------
  function renderTileRight() {
    const r = result;
    const t = r.tiles;
    const money = sheet.money;
    const lumberRows = r.lumber
      .map(
        (l) => `<tr><td><i class="sw" style="background:${l.color}"></i>${esc(l.name)}</td>
        <td>${l.pieces.map((p) => `${fmt(p.thickness)} <span class="muted">(${p.rough.laminate ? `${p.rough.layers}×8/4` : `${p.rough.quarters}/4`})</span><br><span class="muted">${fmt(p.width)} × ${fmt(p.length)}${t.panels.length > 1 ? ` · ${esc(p.panel)}` : ''}</span>`).join('<br>')}</td>
        <td class="r">${l.bfBuy.toFixed(2)}</td><td class="r">${money(l.cost)}</td></tr>`
      )
      .join('');
    const cubes = t.kind === 'cubes';
    $('#rightPanel').innerHTML = `
      <section class="section"><h2>Finished board</h2>
        <div class="big">${fmt(r.board.width)} × ${fmt(r.board.length)} × ${fmt(r.board.thickness)}</div>
        <div class="stats" style="margin-top:10px">
          <div class="stat"><small>Long ${cubes ? 'diamond' : 'hexagon'} sticks</small><b>${t.sticks}</b></div>
          <div class="stat"><small>Slices to crosscut</small><b>${r.total.cuts}</b></div>
          <div class="stat"><small>Lumber to buy</small><b>${r.total.bfBuy.toFixed(2)} bf</b></div>
          <div class="stat"><small>Cost</small><b>${money(r.total.cost)}</b>${r.total.unpriced.length ? '<small>some prices missing</small>' : ''}</div>
        </div>
        <p class="kerf-line"><b>${r.total.cuts} crosscuts × ${fmt(r.settings.kerfCross)} = ${fmt(r.total.crossKerf)}</b> of length lost<br>${r.total.angleRips} angled rips at 30°</p>
        ${r.warnings.map((w) => `<p class="warn">${esc(w)}</p>`).join('')}
      </section>
      <section class="section"><h2>Lumber needed</h2>
        <table class="t"><thead><tr><th>Species</th><th>Milled thickness, width × length</th><th class="r">bf</th><th class="r">Cost</th></tr></thead>
        <tbody>${lumberRows}</tbody>
        <tfoot><tr><td colspan="2">Total (+${r.settings.waste}% waste)</td><td class="r">${r.total.bfBuy.toFixed(2)}</td><td class="r">${money(r.total.cost)}</td></tr></tfoot></table>
        ${r.total.unpriced.length ? `<p class="warn">No price yet for ${esc(r.total.unpriced.join(', '))}. <button class="small" data-act="species">Add prices</button></p>` : ''}
      </section>
      <section class="section"><h2>Glue-up 1: row panels</h2>
        ${t.panels
          .map((pan) => `<div><b>Row ${esc(pan.name)}</b> <span class="muted">· ${pan.sticks.length} sticks · ${fmt(pan.length)} long · ${pan.slices} slices</span>
            <div class="diagram-wrap">${sheet.rowPanelSvg(pan, speciesList, 320)}</div></div>`)
          .join('')}
        <h2 style="margin-top:6px">Glue-up 2: rows</h2>
        <p class="method">Crosscut slices <b>${fmt(t.sliceLength)}</b> long. ${esc(r.method)}</p>
        <p class="row-actions" style="margin-top:12px"><button class="primary" data-act="plan">Build steps</button><button data-act="sheet">Shop sheet</button></p>
      </section>`;
  }

  function renderRight() {
    if (result.tiles) return renderTileRight();
    const r = result;
    const S = r.settings;
    const used = [...new Set(r.panels.flatMap((p) => p.strips.map((s) => s.species)))];
    const code = sheet.codes(speciesList, used);
    const money = sheet.money;
    const lumberRows = r.lumber
      .map(
        (l) => `<tr><td><i class="sw" style="background:${l.color}"></i>${esc(l.name)}</td>
        <td>${l.pieces.map((p) => `${fmt(p.thickness)} <span class="muted">(${p.rough.laminate ? `${p.rough.layers}×8/4` : `${p.rough.quarters}/4`})</span><br><span class="muted">${fmt(p.width)} × ${fmt(p.length)}</span>`).join('<br>')}</td>
        <td class="r">${l.bfBuy.toFixed(2)}</td><td class="r">${money(l.cost)}</td></tr>`
      )
      .join('');
    const kerfLines = r.panels
      .map((p) => `${r.panels.length > 1 ? `Panel ${esc(p.name)}: ` : ''}<b>${p.cuts} crosscuts × ${fmt(S.kerfCross)} = ${fmt(p.crossKerf)}</b> of length lost`)
      .join('<br>');

    $('#rightPanel').innerHTML = `
      <section class="section"><h2>Finished board</h2>
        <div class="big">${fmt(r.board.width)} × ${fmt(r.board.length)} × ${fmt(r.board.thickness)}</div>
        <div class="stats" style="margin-top:10px">
          <div class="stat"><small>Strips to rip</small><b>${r.total.rips}</b></div>
          <div class="stat"><small>Slices to crosscut</small><b>${r.total.cuts}</b></div>
          <div class="stat"><small>Lumber to buy</small><b>${r.total.bfBuy.toFixed(2)} bf</b></div>
          <div class="stat"><small>Cost</small><b>${money(r.total.cost)}</b>${r.total.unpriced.length ? '<small>some prices missing</small>' : ''}</div>
        </div>
        <p class="kerf-line">${kerfLines}<br>${r.total.rips} rips × ${fmt(S.kerfRip)} = ${fmt(r.total.ripKerf)} of width lost${r.total.angleRips ? ` (including ${r.total.angleRips} angled rips for accents)` : ''}</p>
        ${r.warnings.map((w) => `<p class="warn">${esc(w)}</p>`).join('')}
      </section>
      <section class="section"><h2>Lumber needed</h2>
        <table class="t"><thead><tr><th>Species</th><th>Milled thickness, width × length</th><th class="r">bf</th><th class="r">Cost</th></tr></thead>
        <tbody>${lumberRows}</tbody>
        <tfoot><tr><td colspan="2">Total (+${S.waste}% waste)</td><td class="r">${r.total.bfBuy.toFixed(2)}</td><td class="r">${money(r.total.cost)}</td></tr></tfoot></table>
        ${r.total.unpriced.length ? `<p class="warn">No price yet for ${esc(r.total.unpriced.join(', '))}. <button class="small" data-act="species">Add prices</button></p>` : ''}
      </section>
      <section class="section"><h2>Glue-up 1: strip panels</h2>
        ${r.panels
          .map(
            (p) => `<div><b>Panel ${esc(p.name)}</b> <span class="muted">· ${p.strips.length} strips · ${fmt(p.width)} wide × ${fmt(p.length)} long · plane to ${fmt(p.thickness)}</span>
            <div class="diagram-wrap">${sheet.panelSvg(p, speciesList, code, fmt, 320)}</div>${sheet.turnNote(p).replace('<p>', '<p class="method">')}</div>`
          )
          .join('')}
        <h2 style="margin-top:6px">Glue-up 2: slices</h2>
        <p class="method">Crosscut slices <b>${fmt(r.panels[0] ? r.panels[0].sliceLength : 0)}</b> long (${fmt(design.thickness)} + ${fmt(S.flatten)} flattening). ${esc(r.method)}${r.shift ? ` Shift: <b>${fmt(r.shift)}</b>.` : ''}</p>
        <p class="row-actions" style="margin-top:12px"><button class="primary" data-act="plan">Build steps</button><button data-act="sheet">Shop sheet</button></p>
      </section>`;
  }

  // ---------- strip picker (from the 3D preview) ----------
  function renderPicker() {
    const el = $('#picker');
    const s = refStrip(selected);
    if (!s) {
      el.hidden = true;
      return;
    }
    const ref = selected;
    if (ref.tile != null) {
      const count = result.blocks.filter((b) => CB.preview.sameRef(b.ref, ref)).length;
      const cubes = design.pattern === 'cubes';
      el.hidden = false;
      el.innerHTML = `<h4>${ref.tile === 3 ? 'Borders' : cubes ? ['Top faces', 'Left faces', 'Right faces'][ref.tile] : `Wood ${ref.tile + 1}`}</h4>
        <p>${count} pieces on the board use this wood. Pick a species to change them all.</p>
        <div class="swatches">${speciesList
          .map((sp) => `<button data-pick="${sp.id}" aria-pressed="${sp.id === s.species}"><i class="sw" style="background:${sp.color}"></i>${esc(sp.name)}</button>`)
          .join('')}</div>
        <div class="row-actions"><button class="small" data-act="closePicker">Done</button></div>`;
      return;
    }
    const panel = ref.strip == null ? design.panels.find((p) => p.id === ref.panel) : null;
    const index = ref.strip != null ? ref.strip : ref.index;
    const count = result.blocks.filter((b) => CB.preview.sameRef(b.ref, ref)).length;
    el.hidden = false;
    el.innerHTML = `<h4>Strip ${index + 1}${panel ? ` · panel ${esc(panel.name)}` : ''}</h4>
      <p>${count} blocks on the board come from this strip. Pick a species to change them all.</p>
      <div class="swatches">${speciesList
        .map((sp) => `<button data-pick="${sp.id}" aria-pressed="${sp.id === s.species}"><i class="sw" style="background:${sp.color}"></i>${esc(sp.name)}</button>`)
        .join('')}</div>
      <div class="field" style="margin:10px 0 0">${'<label>Width</label>'}${lenInput(`pickW`, s.width)}</div>
      <div class="turns"><span>Turn stick</span>${[0, 90, 180, 270]
        .map((deg) => `<button class="small" data-act="turnPick" data-deg="${deg}" aria-pressed="${(s.rot || 0) === deg}">${deg}°</button>`)
        .join('')}<button class="small" data-act="flipPick" aria-pressed="${!!s.flip}" title="Flip the stick end for end, so its end face is mirrored">⇄ Flip</button></div>
      <div class="row-actions"><button class="small" data-act="closePicker">Done</button></div>`;
  }

  // ---------- paint bucket ----------
  const paint = { on: false, layer: 'main', species: 'sp_walnut', stroke: null };
  function paintBase() {
    // What each block would be with no paint, so painting a block back to
    // its own wood removes the override.
    const r = engine.compute({ ...design, paint: { cells: {}, accents: {} } }, speciesList);
    const base = {};
    r.blocks.forEach((b) => {
      if (b.paintKey != null) base[b.paintKey] = { main: b.species, accent: b.accent ? b.accent.species : b.species };
    });
    return base;
  }
  function paintCount() {
    const p = engine.paintOf(design);
    return Object.keys(p.cells).length + Object.keys(p.accents).length;
  }
  function renderPaint() {
    const el = $('#paintBar');
    $('#btnPaint').setAttribute('aria-pressed', String(paint.on));
    preview.paintMode = paint.on;
    if (!paint.on) {
      el.hidden = true;
      return;
    }
    const tile = engine.isTile(design.pattern);
    const n = paintCount();
    el.hidden = false;
    el.innerHTML = `<h4>Paint bucket</h4>
      <p>Tap or drag over blocks to paint them. Two fingers still zoom.</p>
      <div class="seg" role="radiogroup" aria-label="Paint what">
        <button data-paint-layer="main" aria-checked="${paint.layer === 'main'}">Main</button>
        <button data-paint-layer="accent" aria-checked="${paint.layer === 'accent'}">${tile ? 'Border' : 'Accent'}</button>
      </div>
      <div class="swatches">${speciesList
        .map((sp) => `<button data-paint-sp="${sp.id}" aria-pressed="${sp.id === paint.species}"><i class="sw" style="background:${sp.color}"></i>${esc(sp.name)}</button>`)
        .join('')}</div>
      <div class="paint-foot"><span>${n ? `${n} painted` : 'Nothing painted yet'}</span><span class="spacer"></span>
        ${n ? '<button class="small ghost" data-paint-clear>Clear paint</button>' : ''}
        <button class="small primary" data-paint-done>Done</button></div>`;
  }
  function setPaint(on) {
    paint.on = on;
    const wasArr = !!arrange.axis;
    if (on && wasArr) {
      arrange.axis = null;
      arrange.sel = [];
    }
    if (on && (selected || wasArr)) {
      selected = null;
      update();
    }
    renderPaint();
  }
  function onPaint(b, phase) {
    if (phase === 'start') paint.stroke = { before: snapshot(), base: paintBase(), warned: false };
    if (phase === 'end') {
      const st = paint.stroke;
      paint.stroke = null;
      if (st && snapshot() !== st.before) {
        undo.push(st.before);
        if (undo.length > 200) undo.shift();
        redo = [];
        update();
      }
      return;
    }
    const st = paint.stroke;
    if (!b || !st || b.paintKey == null) return;
    const tile = engine.isTile(design.pattern);
    const accent = paint.layer === 'accent';
    const warn = (msg) => {
      if (!st.warned) toast(msg);
      st.warned = true;
    };
    let map;
    if (tile) {
      if (accent !== !!b.border) return warn(accent ? 'Paint borders with Border picked. That piece is a main piece.' : 'That piece is a border. Pick Border to paint it.');
      map = 'cells';
      if (b.border) map = 'accents';
    } else {
      if (accent && !b.accent) return warn(design.accent && design.accent.enabled ? 'That block has no accent strip.' : 'Turn on the angled accent first, then paint it.');
      map = accent ? 'accents' : 'cells';
    }
    const base = st.base[b.paintKey];
    const baseSp = base ? (accent && !tile ? base.accent : base.main) : null;
    const cur = (design.paint && design.paint[map] && design.paint[map][b.paintKey]) || baseSp;
    if (cur === paint.species) return;
    design.paint = design.paint || { cells: {}, accents: {} };
    const m = { ...(design.paint[map] || {}) };
    if (paint.species === baseSp) delete m[b.paintKey];
    else m[b.paintKey] = paint.species;
    design.paint = { ...design.paint, [map]: m };
    design = engine.normalizeDesign({ ...design, savedAt: design.savedAt });
    update();
  }
  function onPaintClick(e) {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.paintLayer) paint.layer = t.dataset.paintLayer;
    else if (t.dataset.paintSp) paint.species = t.dataset.paintSp;
    else if (t.dataset.paintClear !== undefined) {
      commit((d) => (d.paint = { cells: {}, accents: {}, turns: engine.paintOf(d).turns }));
      toast('Paint cleared.');
    } else if (t.dataset.paintDone !== undefined) return setPaint(false);
    renderPaint();
  }

  // ---------- rows and columns ----------
  // Pick rows or columns on the board, then turn or flip their pieces: the
  // whole line, or every other piece starting on the first or second.
  const arrange = { axis: null, sel: [], pieces: 'all', offset: false };
  function linesOf(axis) {
    // Each row (or column) as its pieces in order.
    const rows = {};
    result.blocks.forEach((b) => (rows[b.row] = rows[b.row] || []).push(b));
    const list = Object.keys(rows)
      .map(Number)
      .sort((a, b) => a - b)
      .map((k) => rows[k].sort((a, b) => a.x - b.x));
    if (axis === 'rows') return list;
    const cols = [];
    list.forEach((row) => row.forEach((b, c) => (cols[c] = cols[c] || []).push(b)));
    return cols;
  }
  function lineIndexOf(b) {
    if (arrange.axis === 'rows') return linesOf('rows').findIndex((l) => l.includes(b));
    const row = linesOf('rows').find((l) => l.includes(b));
    return row ? row.indexOf(b) : -1;
  }
  function arrangeTargets() {
    if (!arrange.axis || !result || !result.blocks) return { lines: [], targets: [] };
    const all = linesOf(arrange.axis);
    const lines = arrange.sel.filter((i) => all[i]).map((i) => all[i]);
    const targets = lines.flatMap((l) => (arrange.pieces === 'all' ? l : l.filter((_, i) => i % 2 === (arrange.offset ? 1 : 0))));
    return { lines: lines.flat(), targets };
  }
  function setArrange(axis) {
    arrange.axis = arrange.axis === axis ? null : axis;
    arrange.sel = [];
    if (arrange.axis && paint.on) setPaint(false);
    if (arrange.axis) selected = null;
    update();
  }
  function renderArrange() {
    const tile = engine.isTile(design.pattern);
    $('#btnRows').hidden = tile;
    $('#btnCols').hidden = tile;
    if (tile && arrange.axis) arrange.axis = null;
    $('#btnRows').setAttribute('aria-pressed', String(arrange.axis === 'rows'));
    $('#btnCols').setAttribute('aria-pressed', String(arrange.axis === 'cols'));
    const el = $('#arrangeBar');
    if (!arrange.axis) {
      el.hidden = true;
      return;
    }
    const word = arrange.axis === 'rows' ? 'row' : 'column';
    const n = arrange.sel.length;
    const { targets } = arrangeTargets();
    const seg = (key, val, label, on) => `<button data-arr-${key}="${val}" aria-checked="${on}">${label}</button>`;
    el.hidden = false;
    el.innerHTML = `<h4>${arrange.axis === 'rows' ? 'Rows' : 'Columns'}</h4>
      <p>${n ? `${n} ${word}${n > 1 ? 's' : ''} picked, ${targets.length} piece${targets.length === 1 ? '' : 's'} outlined.` : `Tap the board to pick a ${word}. Tap again to drop it.`}</p>
      <div class="arr-grid">
        <span>Pick</span><div class="row-actions" style="margin:0"><button class="small" data-arr-pick="all">All</button><button class="small" data-arr-pick="odd">1st, 3rd…</button><button class="small" data-arr-pick="even">2nd, 4th…</button>${n ? '<button class="small ghost" data-arr-pick="none">Clear</button>' : ''}</div>
        <span>Pieces</span><div class="seg" role="radiogroup">${seg('pieces', 'all', `Whole ${word}`, arrange.pieces === 'all')}${seg('pieces', 'alt', 'Every other piece', arrange.pieces === 'alt')}</div>
        ${arrange.pieces === 'alt' ? `<span>Offset</span><div class="seg" role="radiogroup">${seg('offset', '0', 'Start on 1st', !arrange.offset)}${seg('offset', '1', 'Start on 2nd', arrange.offset)}</div>` : ''}
      </div>
      <div class="arr-acts">
        <button class="small" data-arr-do="90"${targets.length ? '' : ' disabled'}>↻ 90°</button>
        <button class="small" data-arr-do="180"${targets.length ? '' : ' disabled'}>↻ 180°</button>
        <button class="small" data-arr-do="270"${targets.length ? '' : ' disabled'}>↺ 90°</button>
        <button class="small" data-arr-do="flip"${targets.length ? '' : ' disabled'} title="Flip end for end, which mirrors the end face">⇄ Flip</button>
        <button class="small ghost" data-arr-do="reset"${targets.length ? '' : ' disabled'}>Reset</button>
        <span class="spacer" style="flex:1"></span>
        <button class="small primary" data-arr-done>Done</button>
      </div>`;
  }
  function arrangeApply(what) {
    const { targets } = arrangeTargets();
    if (!targets.length) return;
    // What each piece is with no single-piece turns, so turning a piece back
    // to its stick's own way drops the override.
    const base = {};
    engine.compute({ ...design, paint: { ...engine.paintOf(design), turns: {} } }, speciesList).blocks.forEach((b) => (base[b.paintKey] = { rot: b.rot || 0, flip: !!b.mirror }));
    commit((d) => {
      const turns = { ...engine.paintOf(d).turns };
      targets.forEach((b) => {
        const k = b.paintKey;
        const bs = base[k] || { rot: 0, flip: false };
        if (what === 'reset') return delete turns[k];
        const cur = turns[k] || { rot: b.rot || 0, flip: !!b.mirror };
        const next = what === 'flip' ? { rot: cur.rot, flip: !cur.flip } : { rot: (cur.rot + Number(what)) % 360, flip: cur.flip };
        if (next.rot === bs.rot && next.flip === bs.flip) delete turns[k];
        else turns[k] = next;
      });
      d.paint = { ...engine.paintOf(d), turns };
    });
  }
  function onArrangeClick(e) {
    const t = e.target.closest('button');
    if (!t || t.disabled) return;
    const ds = t.dataset;
    if (ds.arrDone !== undefined) return setArrange(arrange.axis);
    if (ds.arrDo) return arrangeApply(ds.arrDo);
    if (ds.arrPieces) arrange.pieces = ds.arrPieces;
    if (ds.arrOffset) arrange.offset = ds.arrOffset === '1';
    if (ds.arrPick) {
      const count = linesOf(arrange.axis).length;
      const idx = [...Array(count).keys()];
      arrange.sel = ds.arrPick === 'all' ? idx : ds.arrPick === 'odd' ? idx.filter((i) => i % 2 === 0) : ds.arrPick === 'even' ? idx.filter((i) => i % 2 === 1) : [];
    }
    update();
  }

  // ---------- events ----------
  function onChange(e) {
    const t = e.target;
    const ds = t.dataset;
    if (ds.len !== undefined) {
      const v = units.parseLength(t.value, prefs.units);
      const key = ds.len;
      const allowZero = key.startsWith('set:') || key === 'tile:border';
      if (!Number.isFinite(v) || v < 0 || (!allowZero && v === 0)) {
        t.classList.add('bad');
        toast('Enter a size like 1-1/2, 1.5 or 38mm.');
        return;
      }
      t.classList.remove('bad');
      commit((d) => {
        if (key === 'thickness') d.thickness = v;
        else if (key.startsWith('goal:')) {
          d.goal = { ...goalOf(d), [key.slice(5)]: v };
          applyGoal(d);
        } else if (key === 'rowDepth') d.rowDepth = v;
        else if (key === 'stripWidthAll') d.strips.forEach((s) => (s.width = v));
        else if (key.startsWith('set:')) d.settings[key.slice(4)] = v;
        else if (key.startsWith('panelT:')) d.panels.find((p) => p.id === key.slice(7)).thickness = v;
        else if (key.startsWith('strip:')) {
          const [, ctx, i] = key.split(':');
          stripsOf(ctx)[Number(i)].width = v;
        } else if (key === 'pickW') refStrip(selected).width = v;
        else if (key === 'acc:thickness') d.accent.thickness = v;
        else if (key.startsWith('det:')) d.details[key.slice(4)] = v;
        else if (key.startsWith('tile:')) d.tile[key.slice(5)] = v;
      });
      return;
    }
    if (ds.num !== undefined) {
      const n = Number(t.value);
      if (!Number.isFinite(n)) return;
      commit((d) => {
        if (ds.num === 'stripCount') resize(d.strips, Math.max(1, Math.min(60, Math.round(n))));
        else if (ds.num === 'rows') d.rows = Math.max(1, Math.min(80, Math.round(n)));
        else if (ds.num === 'set:waste') d.settings.waste = Math.max(0, Math.min(100, n));
        else if (ds.num === 'acc:angle') d.accent.angle = n;
        else if (ds.num === 'acc:offset') d.accent.offset = n / 100;
        else if (ds.num === 'tile:boards') d.tile.boards = Math.max(1, Math.min(20, Math.round(n)));
      });
      return;
    }
    if (ds.tileArrange !== undefined) return commit((d) => (d.tile.arrange = t.value));
    if (ds.sp !== undefined) {
      const [ctx, i] = ds.sp.split(':');
      if (ctx === 'tile') return commit((d) => (d.tile.woods[Number(i)].species = t.value));
      commit(() => (stripsOf(ctx)[Number(i)].species = t.value));
      return;
    }
    if (ds.acc !== undefined) {
      return commit((d) => {
        if (ds.acc === 'enabled') d.accent.enabled = t.checked;
        else if (ds.acc === 'alternate') d.accent.alternate = t.value === '1';
        else d.accent[ds.acc] = t.value;
      });
    }
    if (ds.det !== undefined) {
      return commit((d) => {
        if (ds.det === 'groove') d.details.groove = t.checked;
        else if (ds.det === 'bevel') d.details.bevel = Number(t.value);
        else d.details[ds.det] = t.value;
      });
    }
    if (ds.brickShift !== undefined) return commit((d) => (d.brickShift = Number(t.value)));
    if (ds.grain !== undefined) return commit((d) => (d.grain = t.value));
    if (ds.rowTurn !== undefined) return commit((d) => (d.rowTurn = t.checked));
    if (ds.brickFlip !== undefined) return commit((d) => (d.brickFlip = t.checked));
    if (ds.panelName !== undefined) return commit((d) => (d.panels.find((p) => p.id === ds.panelName).name = t.value.trim() || '?'));
    if (ds.rowPanel !== undefined) return commit((d) => (d.rowPlan[Number(ds.rowPanel)].panel = t.value));
    if (ds.rowFlip !== undefined) return commit((d) => (d.rowPlan[Number(ds.rowFlip)].flip = t.checked));
    if (ds.precision !== undefined) {
      prefs.precision = Number(t.value);
      storage.savePrefs(prefs);
      update();
    }
  }

  function onClick(e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    const ds = btn.dataset;
    if (ds.pattern) {
      selected = null;
      return commit((d) => (d.pattern = ds.pattern));
    }
    if (ds.pick) return commit(() => (refStrip(selected).species = ds.pick));
    if (ds.goalPick) {
      selected = null;
      return commit((d) => {
        d.goal = { ...goalOf(d) };
        applyGoal(d, ds.goalPick);
      });
    }
    const act = ds.act;
    if (!act) return;
    const ctx = ds.ctx;
    switch (act) {
      case 'turnStrip':
        return commit(() => {
          const st = stripsOf(ctx)[Number(ds.i)];
          st.rot = ((st.rot || 0) + 90) % 360;
        });
      case 'flipStrip':
        return commit(() => {
          const st = stripsOf(ctx)[Number(ds.i)];
          st.flip = !st.flip;
        });
      case 'flipBulk': {
        const which = $(`[data-flip-which="${ctx}"]`).value;
        return commit(() => stripsOf(ctx).forEach((st, i) => (st.flip = which === 'all' || (which === 'even' && i % 2 === 1))));
      }
      case 'flipPick':
        return commit(() => {
          const st = refStrip(selected);
          st.flip = !st.flip;
        });
      case 'turnBulk': {
        const which = $(`[data-turn-which="${ctx}"]`).value;
        const deg = Number($(`[data-turn-deg="${ctx}"]`).value);
        const list = stripsOf(ctx);
        if (which === 'checker') {
          // Turn every other stick, then turn every other row end for end:
          // with an even strip count that moves the turned squares over one
          // column on alternate rows, like a checkerboard.
          if (ctx !== 'main' || !['stripes', 'checker'].includes(design.pattern)) {
            return toast('Checkerboard turning works with End grain stripes or Checkerboard.');
          }
          if (list.length % 2) return toast('Use an even number of strips so the turned squares alternate on every row.');
          return commit((d) => {
            list.forEach((st, i) => (st.rot = i % 2 === 1 ? deg : 0));
            if (d.pattern === 'stripes') d.rowTurn = true;
          });
        }
        return commit(() => list.forEach((st, i) => {
          if (which === 'all' || i % 2 === 1) st.rot = deg;
        }));
      }
      case 'turnPick':
        return commit(() => (refStrip(selected).rot = Number(ds.deg)));
      case 'addStrip':
        return commit(() => resize(stripsOf(ctx), stripsOf(ctx).length + 1));
      case 'delStrip':
        selected = null;
        return commit(() => stripsOf(ctx).splice(Number(ds.i), 1));
      case 'reverse':
        return commit(() => stripsOf(ctx).reverse());
      case 'mirror':
        return commit(() => {
          const s = stripsOf(ctx);
          const m = s.slice(0, -1).reverse().map((x) => ({ ...x }));
          s.push(...m);
        });
      case 'alternate': {
        const a = $(`[data-fill-a="${ctx}"]`).value;
        const b = $(`[data-fill-b="${ctx}"]`).value;
        return commit(() => stripsOf(ctx).forEach((s, i) => (s.species = i % 2 ? b : a)));
      }
      case 'addPanel':
        return commit((d) => {
          const name = String.fromCharCode(65 + d.panels.length);
          const src = d.panels[d.panels.length - 1];
          d.panels.push({ id: engine.uid('p'), name, thickness: src.thickness, strips: src.strips.map((s) => ({ ...s })) });
        });
      case 'delPanel':
        selected = null;
        return commit((d) => {
          d.panels = d.panels.filter((p) => p.id !== ds.panel);
          d.rowPlan = d.rowPlan.filter((r) => r.panel !== ds.panel);
        });
      case 'addRow':
        return commit((d) => d.rowPlan.push({ ...d.rowPlan[d.rowPlan.length - 1] }));
      case 'delRow':
        return commit((d) => d.rowPlan.splice(Number(ds.i), 1));
      case 'flipAlt':
        return commit((d) => d.rowPlan.forEach((r, i) => (r.flip = i % 2 === 1)));
      case 'rowText': {
        const text = $('[data-row-text]').value.replace(/[\s,]/g, '').toUpperCase();
        const byName = Object.fromEntries(design.panels.map((p) => [p.name.toUpperCase(), p.id]));
        const plan = [...text].map((ch) => byName[ch]);
        if (!plan.length || plan.some((x) => !x)) return toast(`Use panel names: ${design.panels.map((p) => p.name).join(', ')}.`);
        return commit((d) => (d.rowPlan = plan.map((panel, i) => ({ panel, flip: d.rowPlan[i] ? d.rowPlan[i].flip : false }))));
      }
      case 'saveDefaults':
        prefs.defaults = { ...design.settings };
        storage.savePrefs(prefs);
        return toast('New boards will start with these settings.');
      case 'resetDefaults':
        prefs.defaults = null;
        storage.savePrefs(prefs);
        return commit((d) => (d.settings = { ...engine.DEFAULT_SETTINGS }));
      case 'closePicker':
        selected = null;
        return update();
      case 'species':
        return openSpecies();
      case 'stock':
        return openStock();
      case 'fit':
        return openFit();
      case 'clearPaint':
        selected = null;
        return commit((d) => (d.paint = { cells: {}, accents: {}, turns: {} }));
      case 'sheet':
        return openSheet();
      case 'plan':
        return openPlan();
    }
  }

  // ---------- dialogs ----------
  function dialog(title, bodyHtml, buttons, onOpen) {
    const dlg = $('#dialog');
    $('#dialogTitle').textContent = title;
    $('#dialogBody').innerHTML = bodyHtml;
    $('#dialogButtons').innerHTML = buttons
      .map((b) => `<button value="${b.value}" class="${b.cls || ''}">${esc(b.label)}</button>`)
      .join('');
    return new Promise((resolve) => {
      dlg.onclose = () => resolve(dlg.returnValue);
      dlg.returnValue = '';
      dlg.showModal();
      if (onOpen) onOpen(dlg);
    });
  }
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
  }
  async function confirmDialog(title, text, ok = 'OK') {
    return (await dialog(title, `<p>${esc(text)}</p>`, [{ label: 'Cancel', value: 'cancel', cls: 'ghost' }, { label: ok, value: 'ok', cls: 'primary' }])) === 'ok';
  }

  function save() {
    if (storage.saveDesign(design)) {
      lastSaved = snapshot();
      toast(`Saved “${design.name}” in this browser.`);
    } else toast('Couldn’t save. The browser’s storage may be full or blocked.');
    update();
  }

  async function guardUnsaved() {
    if (lastSaved === snapshot() || pristine === snapshot()) return true;
    return confirmDialog('Leave this board?', `“${design.name}” has changes that aren’t saved. Its latest state is still kept until you open another board.`, 'Continue without saving');
  }

  function load(d) {
    design = d;
    undo = [];
    redo = [];
    selected = null;
    lastSaved = savedSnapshotFor(design);
    update();
  }

  async function openSaved() {
    const list = storage.listDesigns();
    if (!list.length) return toast('No saved boards yet. Use Save to keep one.');
    const render = () =>
      storage
        .listDesigns()
        .map(
          (x) => `<div class="item"><div><b>${esc(x.name)}</b><small>${esc(engine.PATTERNS[x.pattern] ? engine.PATTERNS[x.pattern].label : '')} · ${x.savedAt ? new Date(x.savedAt).toLocaleString() : ''}</small></div>
          <button type="button" class="small primary" data-open="${x.id}">Open</button>
          <button type="button" class="small danger" data-del="${x.id}">Delete</button></div>`
        )
        .join('') || '<p class="muted">No saved boards.</p>';
    let chosen = null;
    await dialog('Saved boards', `<div class="saved-list">${render()}</div>`, [{ label: 'Close', value: 'close', cls: 'ghost' }], (dlg) => {
      $('.saved-list', dlg).onclick = async (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.open) {
          chosen = b.dataset.open;
          dlg.close('open');
        } else if (b.dataset.del) {
          if (b.dataset.armed !== '1') {
            b.dataset.armed = '1';
            b.textContent = 'Tap again to delete';
            return;
          }
          {
            storage.deleteDesign(b.dataset.del);
            $('.saved-list', dlg).innerHTML = render();
            if (b.dataset.del === design.id) lastSaved = null;
            update();
          }
        }
      };
    });
    if (chosen && chosen !== design.id) {
      if (!(await guardUnsaved())) return;
      load(storage.loadDesign(chosen));
    }
  }

  async function openStock() {
    const settings = { ...engine.DEFAULT_SETTINGS, ...(prefs.defaults || {}) };
    const svgs = {};
    const card = (p, i, hidden) => {
      if (!svgs[i]) {
        const d = CB.presets.make(p, settings);
        const r = engine.compute(d, speciesList);
        svgs[i] = { svg: sheet.boardSvg(r, speciesList, sheet.codes(speciesList, []), 150).replace(/<text[^>]*>[^<]*<\/text>/g, ''), size: `${fmt(r.board.width)} × ${fmt(r.board.length)} · ${esc(engine.PATTERNS[d.pattern].label)}` };
      }
      return `<div class="stock-item${hidden ? ' is-hidden' : ''}">
        <button type="button" class="stock-card" data-stock="${i}">
          ${svgs[i].svg}
          <b>${esc(p.name)}</b>
          <small>${svgs[i].size}</small>
          <span>${esc(p.blurb)}</span>
        </button>
        <button type="button" class="stock-hide small ghost" data-stock-hide="${i}">${hidden ? 'Bring back' : 'Hide'}</button>
      </div>`;
    };
    let showHidden = false;
    const hiddenSet = () => new Set(prefs.hiddenStock || []);
    const mineCard = (m) => {
      const r = engine.compute(engine.normalizeDesign(m.design), speciesList);
      return `<div class="stock-item">
        <button type="button" class="stock-card" data-mystock="${esc(m.id)}">
          ${sheet.boardSvg(r, speciesList, sheet.codes(speciesList, []), 150).replace(/<text[^>]*>[^<]*<\/text>/g, '')}
          <b>${esc(m.name)}</b>
          <small>${fmt(r.board.width)} × ${fmt(r.board.length)} · ${esc(engine.PATTERNS[m.design.pattern] ? engine.PATTERNS[m.design.pattern].label : '')}</small>
          ${m.blurb ? `<span>${esc(m.blurb)}</span>` : ''}
        </button>
        <button type="button" class="stock-hide small ghost" data-mystock-del="${esc(m.id)}">Delete</button>
      </div>`;
    };
    const render = () => {
      const hid = hiddenSet();
      const mine = prefs.myStock || [];
      const list = CB.presets.PRESETS.map((p, i) => [p, i]);
      const shown = list.filter(([p]) => !hid.has(p.name));
      const gone = list.filter(([p]) => hid.has(p.name));
      return `<p class="row-actions" style="margin:0 0 12px"><button type="button" class="small" data-stock-save>+ Save this board as a stock design</button></p>
        ${mine.length ? `<h4 class="stock-head">Your designs</h4><div class="stock-grid">${mine.map(mineCard).join('')}</div><h4 class="stock-head">Built in</h4>` : ''}
        <div class="stock-grid">${shown.map(([p, i]) => card(p, i, false)).join('')}</div>
        ${gone.length ? `<p class="row-actions" style="margin-top:14px"><button type="button" class="small" data-stock-toggle>${showHidden ? 'Hide the hidden designs' : `Show ${gone.length} hidden design${gone.length > 1 ? 's' : ''}`}</button></p>` : ''}
        ${showHidden && gone.length ? `<div class="stock-grid">${gone.map(([p, i]) => card(p, i, true)).join('')}</div>` : ''}`;
    };
    let chosen = null;
    await dialog('Stock designs', `<p class="muted" style="margin:0 0 12px">Pick one to start a new board. Your kerf and allowance settings carry over, and you can change anything after. Hide the ones you don't want.</p><div class="stock-wrap">${render()}</div>`, [{ label: 'Close', value: 'close', cls: 'ghost' }], (dlg) => {
      const wrap = $('.stock-wrap', dlg);
      wrap.onclick = async (e) => {
        if (e.target.closest('[data-stock-save]')) {
          chosen = { save: true };
          dlg.close('save');
          return;
        }
        const delBtn = e.target.closest('[data-mystock-del]');
        if (delBtn) {
          if (delBtn.dataset.armed !== '1') {
            delBtn.dataset.armed = '1';
            delBtn.textContent = 'Tap again to delete';
            return;
          }
          prefs.myStock = (prefs.myStock || []).filter((m) => m.id !== delBtn.dataset.mystockDel);
          storage.savePrefs(prefs);
          wrap.innerHTML = render();
          return;
        }
        const mineBtn = e.target.closest('[data-mystock]');
        if (mineBtn) {
          const m = (prefs.myStock || []).find((x) => x.id === mineBtn.dataset.mystock);
          if (m) chosen = { custom: m };
          dlg.close('pick');
          return;
        }
        const hideBtn = e.target.closest('[data-stock-hide]');
        if (hideBtn) {
          const name = CB.presets.PRESETS[Number(hideBtn.dataset.stockHide)].name;
          const hid = hiddenSet();
          if (hid.has(name)) hid.delete(name);
          else hid.add(name);
          prefs.hiddenStock = [...hid];
          storage.savePrefs(prefs);
          wrap.innerHTML = render();
          return;
        }
        if (e.target.closest('[data-stock-toggle]')) {
          showHidden = !showHidden;
          wrap.innerHTML = render();
          return;
        }
        const b = e.target.closest('[data-stock]');
        if (!b) return;
        chosen = CB.presets.PRESETS[Number(b.dataset.stock)];
        dlg.close('pick');
      };
    });
    if (!chosen) return;
    if (chosen.save) return saveAsStock();
    if (!(await guardUnsaved())) return;
    const made = chosen.custom
      ? engine.normalizeDesign({ ...JSON.parse(JSON.stringify(chosen.custom.design)), id: engine.uid('bd'), name: chosen.custom.name })
      : CB.presets.make(chosen, settings);
    if (chosen.custom) chosen = chosen.custom;
    const needed = [...new Set([...made.strips, ...made.panels.flatMap((p) => p.strips), ...made.tile.woods].map((x) => x.species).concat(made.accent.enabled ? [made.accent.species] : []))];
    const missing = CB.species.defaults().filter((x) => needed.includes(x.id) && !speciesList.some((y) => y.id === x.id));
    if (missing.length) {
      speciesList = speciesList.concat(missing);
      storage.saveSpecies(speciesList);
    }
    load(made);
    pristine = snapshot();
    toast(`Started \u201c${chosen.name}\u201d. Save it to keep it.`);
  }

  // Keep the current board as one of your own stock designs.
  async function saveAsStock() {
    const res = await dialog(
      'Save as a stock design',
      `<p class="muted" style="margin:0 0 12px">It shows up at the top of Stock designs, so you can start new boards from it. Your woods, sizes and settings are kept.</p>
      ${field('Name', `<div class="inp"><input type="text" data-stock-name value="${esc(design.name)}" /></div>`)}
      ${field('Note', `<div class="inp"><input type="text" data-stock-note placeholder="Optional" /></div>`)}`,
      [{ label: 'Cancel', value: 'cancel', cls: 'ghost' }, { label: 'Save', value: 'save', cls: 'primary' }],
      (dlg) => {
        const n = $('[data-stock-name]', dlg);
        n.focus();
        n.select();
      }
    );
    if (res !== 'save') return;
    const name = ($('#dialog [data-stock-name]').value || '').trim() || design.name;
    const blurb = ($('#dialog [data-stock-note]').value || '').trim();
    const { id, savedAt, ...rest } = JSON.parse(JSON.stringify(design));
    const list = (prefs.myStock || []).filter((m) => m.name !== name);
    list.unshift({ id: engine.uid('st'), name, blurb, design: { ...rest, name } });
    prefs.myStock = list;
    storage.savePrefs(prefs);
    toast(`Saved “${name}” to your stock designs.`);
  }

  // ---------- strip fitter ----------
  async function openFit() {
    const plaid = design.pattern === 'plaid';
    const step = prefs.units === 'mm' ? 1 : IN / 16;
    const round = (v) => Math.round(v / step) * step;
    const widths = design.strips.map((x) => x.width);
    const uniform = !plaid && widths.every((w) => Math.abs(w - widths[0]) < 1e-6);
    const squares = uniform && Math.abs(design.rowDepth - widths[0]) < 1e-6;
    const target = { width: round(result.board.width), length: round(result.board.length), stripWidth: plaid ? 0 : widths.reduce((a, b) => a + b, 0) / widths.length, square: squares };
    let options = [];
    const inp = (key, v) => `<div class="inp"><input type="text" inputmode="decimal" data-fit="${key}" value="${esc(fmt(v, false))}" /><span>${unitLabel()}</span></div>`;
    const body = `<p class="muted" style="margin:0 0 12px">Type the finished size you want. Pick one of the options to use it; your woods and pattern stay the same.</p>
      <div class="fit-fields">
        ${field('Width', inp('width', target.width), 'Across the strips')}
        ${field('Length', inp('length', target.length), 'Along the board')}
        ${plaid ? '' : field('Strip width about', inp('stripWidth', target.stripWidth), 'Sets how many strips')}
      </div>
      ${squares ? '<label class="check"><input type="checkbox" data-fit-square checked/> Keep the squares square</label>' : ''}
      <div class="fit-list"></div>`;
    const list = () => {
      const code = sheet.codes(speciesList, []);
      if (!options.length) return '<p class="warn">Enter a width and length.</p>';
      return options
        .map((o, i) => {
          const r = engine.compute(engine.normalizeDesign(o.design), speciesList);
          const what = plaid
            ? `Same layout, strips and rows scaled`
            : `${o.n} strips${o.stripWidth ? ` at ${fmt(o.stripWidth)}` : ''} \u00b7 ${o.rows} rows${o.rowDepth ? ` at ${fmt(o.rowDepth)}` : ''}`;
          return `<button type="button" class="fit-card${o.best ? ' best' : ''}" data-fit-pick="${i}">
            ${sheet.boardSvg(r, speciesList, code, 96).replace(/<text[^>]*>[^<]*<\/text>/g, '')}
            <span><b>${fmt(o.board.width)} \u00d7 ${fmt(o.board.length)}</b>${o.best ? ' <em>closest</em>' : ''}${o.keep && !plaid ? ' <em>same count</em>' : ''}<br><small>${what}</small></span>
          </button>`;
        })
        .join('');
    };
    let chosen = null;
    await dialog('Fit to a size', body, [{ label: 'Cancel', value: 'cancel', cls: 'ghost' }], (dlg) => {
      const refresh = () => {
        options = engine.fitOptions(design, speciesList, { ...target, step });
        $('.fit-list', dlg).innerHTML = list();
      };
      dlg.querySelectorAll('[data-fit]').forEach((el) =>
        el.addEventListener('change', () => {
          const v = units.parseLength(el.value, prefs.units);
          if (!Number.isFinite(v) || v <= 0) {
            el.classList.add('bad');
            return;
          }
          el.classList.remove('bad');
          target[el.dataset.fit] = v;
          refresh();
        })
      );
      const sq = $('[data-fit-square]', dlg);
      if (sq) sq.onchange = () => ((target.square = sq.checked), refresh());
      $('.fit-list', dlg).onclick = (e) => {
        const b = e.target.closest('[data-fit-pick]');
        if (!b) return;
        chosen = options[Number(b.dataset.fitPick)];
        dlg.close('pick');
      };
      refresh();
    });
    if (!chosen) return;
    selected = null;
    commit((d) => {
      const x = chosen.design;
      if (plaid) d.panels = x.panels;
      else {
        d.strips = x.strips;
        d.rows = x.rows;
        d.rowDepth = x.rowDepth;
      }
    });
    toast(`Now ${fmt(result.board.width)} \u00d7 ${fmt(result.board.length)}.`);
  }

  async function openSpecies() {
    let work = speciesList.map((s) => ({ ...s }));
    const used = new Set(result.panels.flatMap((p) => p.strips.map((s) => s.species)));
    const row = (s) => `<tr data-id="${s.id}">
      <td><input type="color" data-f="color" value="${s.color}" aria-label="Colour"/></td>
      <td class="streak-cell"><label title="Dark grain lines, like zebrawood"><input type="checkbox" data-f="hasStreak"${s.streak ? ' checked' : ''}/></label><input type="color" data-f="streak" value="${s.streak || '#3a2414'}" aria-label="Grain colour"${s.streak ? '' : ' disabled'}/></td>
      <td><input class="plain" data-f="name" value="${esc(s.name)}" style="width:140px" aria-label="Name"/></td>
      <td><div class="inp" style="width:96px"><span style="padding:0 0 0 7px">$</span><input type="number" step="0.01" min="0" data-f="price" value="${s.price ?? ''}" placeholder="0.00" aria-label="Price per board foot"/></div></td>
      <td><input class="plain" data-f="supplier" value="${esc(s.supplier)}" style="width:170px" placeholder="Where you bought it" aria-label="Last purchased from"/></td>
      <td><input class="plain" type="date" data-f="lastBought" value="${esc(s.lastBought)}" aria-label="Last purchase date"/></td>
      <td><input class="plain" data-f="notes" value="${esc(s.notes)}" style="width:140px" aria-label="Notes"/></td>
      <td><button type="button" class="x" data-del title="${used.has(s.id) ? 'Used in this board' : 'Delete'}"${used.has(s.id) ? ' disabled' : ''}>✕</button></td></tr>`;
    const body = () => `<div class="species-wrap"><table class="species-table"><thead><tr><th>Colour</th><th>Grain</th><th>Species</th><th>$ / bf</th><th>Last purchased from</th><th>Date</th><th>Notes</th><th></th></tr></thead>
      <tbody>${work.map(row).join('')}</tbody></table></div>
      <div class="row-actions"><button type="button" class="small" data-add>+ Add species</button></div>`;
    const res = await dialog('Species library', body(), [{ label: 'Cancel', value: 'cancel', cls: 'ghost' }, { label: 'Save', value: 'save', cls: 'primary' }], (dlg) => {
      const wrap = $('#dialogBody', dlg);
      wrap.oninput = (e) => {
        const tr = e.target.closest('tr');
        if (!tr) return;
        const s = work.find((x) => x.id === tr.dataset.id);
        const f = e.target.dataset.f;
        if (f === 'price') s.price = e.target.value === '' ? null : Number(e.target.value);
        else if (f === 'hasStreak') {
          const picker = tr.querySelector('[data-f="streak"]');
          picker.disabled = !e.target.checked;
          s.streak = e.target.checked ? picker.value : '';
        }
        else s[f] = e.target.value;
      };
      wrap.onclick = (e) => {
        if (e.target.closest('[data-add]')) {
          work.push(CB.species.newSpecies());
          wrap.innerHTML = body();
          const inputs = $$('input[data-f="name"]', wrap);
          inputs[inputs.length - 1].select();
        } else if (e.target.closest('[data-del]')) {
          const id = e.target.closest('tr').dataset.id;
          work = work.filter((x) => x.id !== id);
          wrap.innerHTML = body();
        }
      };
    });
    if (res === 'save') {
      speciesList = CB.species.normalize(work);
      storage.saveSpecies(speciesList);
      update();
      toast('Species saved.');
    }
  }

  // ---------- build steps ----------
  const PROGRESS = 'cutting-board-designer.progress';
  function readProgress() {
    try {
      return JSON.parse(localStorage.getItem(PROGRESS)) || {};
    } catch (e) {
      return {};
    }
  }
  function writeProgress(all) {
    try {
      localStorage.setItem(PROGRESS, JSON.stringify(all));
    } catch (e) {
      /* ticks just won't be remembered */
    }
  }
  let planSteps = [];
  let planPics = {};
  function drawPics() {
    requestAnimationFrame(() =>
      $$('#planTrack canvas[data-pic]').forEach((c) => {
        const pic = planPics[c.dataset.pic];
        CB.illustrate.draw(c, pic.boxes, speciesList, { labels: pic.labels, yaw: pic.yaw, pitch: pic.pitch });
      })
    );
  }
  let planIndex = 0;

  function openPlan() {
    planSteps = CB.planner.steps(design, result, speciesList, prefs);
    planPics = CB.illustrate.stages(design, result);
    const done = readProgress()[design.id] || {};
    $('#planTitle').textContent = design.name;
    $('#planTrack').innerHTML = planSteps
      .map(
        (st, i) => `<section class="plan-step" data-i="${i}"><div class="plan-card">
          <p class="eyebrow">Step ${i + 1} of ${planSteps.length}</p>
          <h2>${esc(st.title)}</h2>
          <p class="lead">${esc(st.lead)}</p>
          ${planPics[st.key] ? `<canvas class="pic" data-pic="${st.key}" aria-label="Picture of this step"></canvas>` : ''}
          ${st.body}
          <label class="done"><input type="checkbox" data-done="${st.key}"${done[st.key] ? ' checked' : ''}/> Done</label>
        </div></section>`
      )
      .join('');
    $('#planView').hidden = false;
    drawPics();
    // Start at the first step that isn't ticked.
    const first = planSteps.findIndex((st) => !done[st.key]);
    goStep(first < 0 ? 0 : first, false);
  }

  function renderPlanNav() {
    const done = readProgress()[design.id] || {};
    $('#planDots').innerHTML = planSteps
      .map((st, i) => `<button class="${i === planIndex ? 'on' : ''}${done[st.key] ? ' done' : ''}" data-go="${i}" aria-label="Step ${i + 1}: ${esc(st.title)}"></button>`)
      .join('');
    const n = Object.keys(done).filter((k) => planSteps.some((st) => st.key === k)).length;
    $('#planCount').textContent = `${n} of ${planSteps.length} done`;
    $('#btnPlanPrev').disabled = planIndex === 0;
    $('#btnPlanNext').textContent = planIndex === planSteps.length - 1 ? 'Close' : 'Next';
  }

  function goStep(i, smooth = true) {
    planIndex = Math.max(0, Math.min(planSteps.length - 1, i));
    const track = $('#planTrack');
    track.scrollTo({ left: planIndex * track.clientWidth, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' });
    const step = $$('.plan-step', track)[planIndex];
    if (step) step.scrollTop = 0;
    renderPlanNav();
  }

  function openSheet() {
    $('#sheetBody').innerHTML = sheet.html(design, result, speciesList, prefs);
    $('#sheetView').hidden = false;
    $('#sheetView').scrollTop = 0;
  }

  async function fileAction(kind) {
    $('#fileMenu').hidden = true;
    if (kind === 'new') {
      if (!(await guardUnsaved())) return;
      load(freshDesign('Untitled board'));
      pristine = snapshot();
    } else if (kind === 'stock') openStock();
    else if (kind === 'saveStock') saveAsStock();
    else if (kind === 'open') openSaved();
    else if (kind === 'duplicate') {
      design = engine.normalizeDesign({ ...JSON.parse(JSON.stringify(design)), id: engine.uid('bd'), name: `${design.name} copy` });
      storage.saveDesign(design);
      lastSaved = snapshot();
      update();
      toast('Saved a copy. You’re now editing the copy.');
    } else if (kind === 'exportDesign') {
      storage.download(`${slug(design.name)}.board.json`, JSON.stringify(storage.backup(design), null, 2));
    } else if (kind === 'exportAll') {
      storage.download(`cutting-boards-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(storage.backup(), null, 2));
    } else if (kind === 'import') $('#fileInput').click();
  }
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'board';

  async function importFile(file) {
    try {
      const data = JSON.parse(await file.text());
      const res = storage.restore(data);
      speciesList = storage.loadSpecies();
      prefs = storage.loadPrefs();
      if (res.designs.length === 1) {
        if (await guardUnsaved()) load(res.designs[0]);
      } else update();
      toast(`Loaded ${res.designs.length} board${res.designs.length === 1 ? '' : 's'} and ${res.species} species.`);
    } catch (e) {
      toast(e.message && e.message.includes('Cutting Board') ? e.message : 'That file couldn’t be read.');
    }
  }

  // ---------- wire up ----------
  const preview = new CB.Preview($('#preview'), {
    onPick: (b) => {
      if (arrange.axis) {
        if (!b) return;
        const i = lineIndexOf(b);
        if (i < 0) return;
        arrange.sel = arrange.sel.includes(i) ? arrange.sel.filter((x) => x !== i) : [...arrange.sel, i].sort((a, c) => a - c);
        return update();
      }
      selected = b ? b.ref : null;
      update();
    },
    onPaint,
  });
  $('#btnPaint').onclick = () => setPaint(!paint.on);
  $('#paintBar').addEventListener('click', onPaintClick);
  $('#btnRows').onclick = () => setArrange('rows');
  $('#btnCols').onclick = () => setArrange('cols');
  $('#arrangeBar').addEventListener('click', onArrangeClick);

  $('#leftPanel').addEventListener('change', onChange);
  $('#leftPanel').addEventListener('click', onClick);
  $('#leftPanel').addEventListener('toggle', (e) => {
    if (e.target.matches('[data-fine]')) fineOpen = e.target.open;
    if (e.target.matches('[data-allow]')) {
      prefs.allowOpen = e.target.open;
      storage.savePrefs(prefs);
    }
  }, true);
  $('#leftPanel').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input[data-row-text]')) $('[data-act="rowText"]').click();
  });
  $('#rightPanel').addEventListener('click', onClick);
  $('#picker').addEventListener('change', onChange);
  $('#picker').addEventListener('click', onClick);

  $('#designName').addEventListener('change', (e) => commit((d) => (d.name = e.target.value.trim() || 'Untitled board')));
  $('#btnUndo').onclick = doUndo;
  $('#btnRedo').onclick = doRedo;
  $('#btnSave').onclick = save;
  $('#btnSpecies').onclick = openSpecies;
  $('#btnSheet').onclick = openSheet;
  $('#btnPlan').onclick = openPlan;
  $('#btnClosePlan').onclick = () => ($('#planView').hidden = true);
  $('#btnPlanPrev').onclick = () => goStep(planIndex - 1);
  $('#btnPlanNext').onclick = () => (planIndex === planSteps.length - 1 ? ($('#planView').hidden = true) : goStep(planIndex + 1));
  $('#planDots').onclick = (e) => {
    const b = e.target.closest('[data-go]');
    if (b) goStep(Number(b.dataset.go));
  };
  $('#btnPlanReset').onclick = () => {
    const all = readProgress();
    delete all[design.id];
    writeProgress(all);
    $$('[data-done]').forEach((x) => (x.checked = false));
    renderPlanNav();
  };
  $('#planTrack').addEventListener('change', (e) => {
    const key = e.target.dataset.done;
    if (!key) return;
    const all = readProgress();
    const mine = (all[design.id] = all[design.id] || {});
    if (e.target.checked) mine[key] = true;
    else delete mine[key];
    writeProgress(all);
    renderPlanNav();
  });
  $('#planTrack').addEventListener('scroll', () => {
    const track = $('#planTrack');
    const i = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
    if (i !== planIndex) {
      planIndex = i;
      renderPlanNav();
    }
  }, { passive: true });
  window.addEventListener('resize', () => {
    if (!$('#planView').hidden) {
      goStep(planIndex, false);
      drawPics();
    }
  });
  $('#btnPrint').onclick = () => window.print();
  $('#btnCloseSheet').onclick = () => ($('#sheetView').hidden = true);
  $$('.units button').forEach(
    (b) =>
      (b.onclick = () => {
        prefs.units = b.dataset.units;
        storage.savePrefs(prefs);
        update();
      })
  );
  $$('.views button').forEach((b) => {
    b.onclick = () => {
      preview.setView(b.dataset.view);
      $$('.views button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    };
  });
  $('.views button[data-view="angle"]').setAttribute('aria-checked', 'true');
  $('#btnFile').onclick = (e) => {
    e.stopPropagation();
    $('#fileMenu').hidden = !$('#fileMenu').hidden;
  };
  $('#fileMenu').onclick = (e) => {
    const b = e.target.closest('[data-file]');
    if (b) fileAction(b.dataset.file);
  };
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.menu-wrap')) $('#fileMenu').hidden = true;
  });
  $('#fileInput').onchange = (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) importFile(f);
  };
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const typing = e.target.matches('input, select, textarea');
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (document.activeElement) document.activeElement.blur();
      save();
    } else if (mod && !typing && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      e.shiftKey ? doRedo() : doUndo();
    } else if (mod && !typing && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      doRedo();
    } else if (!$('#planView').hidden && !typing && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      goStep(planIndex + (e.key === 'ArrowRight' ? 1 : -1));
    } else if (e.key === 'Escape') {
      if (!$('#planView').hidden) $('#planView').hidden = true;
      else if (!$('#sheetView').hidden) $('#sheetView').hidden = true;
      else if (selected) {
        selected = null;
        update();
      }
    }
  });
  window.addEventListener('beforeprint', () => {
    if ($('#sheetView').hidden) openSheet();
  });

  if (window.CB_PREVIEW) {
    $('#btnPrint').hidden = true;
    $('.sheet-bar .muted').textContent = 'Printing and PDF work in the downloaded app.';
    $$('[data-file="exportDesign"], [data-file="exportAll"]').forEach((b) => (b.hidden = true));
  }

  update();
})();
