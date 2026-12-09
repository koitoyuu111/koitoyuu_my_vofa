/* FluxScope — Synex-Style Free-Grid Personal Workbench
 *
 * 特性：
 * - 12 x 8 栅格自由排版：拖动标题栏移动，拖动右下角缩放，支持多页签与自动保存
 * - 右键空白处添加控件：实时波形图 / 数值卡 / 圆弧表盘 / 参数滑条 / 指令按钮 / 模式切换 / 终端
 * - 波形图右键菜单：独立开关「自适应通道 (Auto-Channels)」与「自适应波形 (Auto-Y 动态纵轴)」、
 *   手动选通道、固定 Y 刻度、线图/点线图切换、导出本图 PNG 截图
 */

(function () {
  const GRID_COLS = 12;
  const GRID_ROWS = 8;

  function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function themeColors() {
    const cs = getComputedStyle(document.documentElement);
    const g = (k, fb) => cs.getPropertyValue(k).trim() || fb;
    return {
      canvas: g("--bg-canvas", "#141416"),
      gridMajor: g("--bg-grid-major", "#25262B"),
      border: g("--border", "#2D2F36"),
      text: g("--text-primary", "#E6E7EB"),
      textSec: g("--text-secondary", "#989CA6"),
      accent: g("--accent", "#38BDF8"),
    };
  }

  function niceStep(span, targetTicks) {
    if (span <= 0 || !isFinite(span)) return 1;
    const raw = span / Math.max(1, targetTicks);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    let mult = 1;
    if (norm >= 5) mult = 5;
    else if (norm >= 2) mult = 2;
    return mult * mag;
  }

  function fmtNum(v, dec) {
    if (!Number.isFinite(v)) return "--";
    if (Math.abs(v) >= 100000) return v.toExponential(1);
    return Number(v.toFixed(dec ?? 2)).toString();
  }

  function computeAutoXY(traces, fallbackTMin, fallbackTMax) {
    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const tr of traces) {
      if (!tr.t || !tr.y || tr.y.length === 0) continue;
      const g = Number.isFinite(tr.gain) ? tr.gain : 1.0;
      for (let i = 0; i < tr.y.length; i++) {
        const tv = tr.t[i];
        const yv = tr.y[i] * g;
        if (Number.isFinite(tv)) {
          if (tv < xMin) xMin = tv;
          if (tv > xMax) xMax = tv;
        }
        if (Number.isFinite(yv) && Math.abs(yv) <= 1e8) {
          if (yv < yMin) yMin = yv;
          if (yv > yMax) yMax = yv;
        }
      }
    }
    if (!Number.isFinite(xMin) || !Number.isFinite(xMax)) {
      xMin = fallbackTMin;
      xMax = fallbackTMax;
    }
    if (Math.abs(xMax - xMin) < 1e-6) {
      xMin -= 0.5;
      xMax += 0.5;
    } else {
      // 左右各留 2% 边距，保证曲线水平居中不贴边
      const xPad = (xMax - xMin) * 0.02;
      xMin -= xPad;
      xMax += xPad;
    }

    if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
      yMin = -1;
      yMax = 1;
    } else if (Math.abs(yMax - yMin) < 1e-6) {
      const yPad = Math.max(1.0, Math.abs(yMax) * 0.15);
      yMin -= yPad;
      yMax += yPad;
    } else {
      // 上下各留 12% 边距，保证曲线垂直居中
      const yPad = (yMax - yMin) * 0.12;
      yMin -= yPad;
      yMax += yPad;
    }
    return { xMin, xMax, yMin, yMax };
  }

  function createDefaultPages() {
    return [
      {
        id: "wb_main",
        name: "4310 主工作台",
        tiles: [
          {
            id: "t_plot_main",
            type: "plot",
            title: "主波形图",
            x: 0,
            y: 0,
            w: 8,
            h: 5,
            z: 1,
            autoChannels: true,
            autoY: true,
            channels: ["CH0", "CH1", "CH2"],
            plotStyle: "line",
            yMin: -100,
            yMax: 100,
          },
          {
            id: "t_plot_cur",
            type: "plot",
            title: "电流与电压矢量",
            x: 0,
            y: 5,
            w: 8,
            h: 3,
            z: 2,
            autoChannels: false,
            autoY: true,
            channels: ["CH3", "CH4", "CH8"],
            plotStyle: "line",
            yMin: -2,
            yMax: 15,
          },
          {
            id: "t_modes",
            type: "mode_bar",
            title: "模式切换（切模式必失能）",
            x: 8,
            y: 0,
            w: 4,
            h: 2,
            z: 3,
          },
          {
            id: "t_slider_rpm",
            type: "slider",
            title: "目标转速 RPM",
            x: 8,
            y: 2,
            w: 4,
            h: 2,
            z: 4,
            cmdId: 0x15,
            min: -1500,
            max: 1500,
            step: 10,
            value: 0,
            unit: "RPM",
          },
          {
            id: "t_slider_iq",
            type: "slider",
            title: "Iq 目标电流 (±1.5A)",
            x: 8,
            y: 4,
            w: 4,
            h: 2,
            z: 5,
            cmdId: 0x21,
            min: -1.5,
            max: 1.5,
            step: 0.05,
            value: 0,
            unit: "A",
          },
          {
            id: "t_gauge_rpm",
            type: "gauge",
            title: "实测转速",
            x: 8,
            y: 6,
            w: 2,
            h: 2,
            z: 6,
            channel: "CH1",
            min: -1500,
            max: 1500,
            unit: "RPM",
            decimals: 1,
          },
          {
            id: "t_val_grid",
            type: "value",
            title: "关键遥测数值",
            x: 10,
            y: 6,
            w: 2,
            h: 2,
            z: 7,
            channels: ["CH0", "CH1", "CH4", "CH8"],
          },
        ],
      },
    ];
  }

  function createWorkbenchController(deps) {
    const { getProfile, onPersist, showToast, sendFocCmd, switchVofaGroup, exportAllCsv } = deps;

    let activePageId = null;
    let lastViewport = null;
    let topZ = 20;
    let ctxMenuEl = null;
    let modalEl = null;
    let hoverState = new Map(); // tileId -> { xPx, tHover }
    let tileResizeObserver = null;

    function ensurePages() {
      const prof = getProfile();
      if (!prof) return [];
      if (!Array.isArray(prof.workbench_pages) || prof.workbench_pages.length === 0) {
        prof.workbench_pages = createDefaultPages();
      }
      if (!activePageId || !prof.workbench_pages.some((p) => p.id === activePageId)) {
        activePageId = prof.workbench_pages[0].id;
      }
      return prof.workbench_pages;
    }

    function getActivePage() {
      const pages = ensurePages();
      return pages.find((p) => p.id === activePageId) || pages[0] || null;
    }

    function save() {
      if (onPersist) onPersist(false);
    }

    function closeContextMenu() {
      if (ctxMenuEl) {
        ctxMenuEl.style.display = "none";
        ctxMenuEl.innerHTML = "";
      }
    }

    function ensureContextMenu() {
      if (ctxMenuEl) return ctxMenuEl;
      ctxMenuEl = document.createElement("div");
      ctxMenuEl.className = "wb-ctx-menu";
      ctxMenuEl.style.display = "none";
      document.body.appendChild(ctxMenuEl);
      window.addEventListener("click", (e) => {
        if (ctxMenuEl && !ctxMenuEl.contains(e.target)) closeContextMenu();
      });
      window.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          closeContextMenu();
          closeModal();
        }
      });
      return ctxMenuEl;
    }

    function showContextMenu(x, y, items) {
      const menu = ensureContextMenu();
      menu.innerHTML = "";
      items.forEach((it) => {
        if (it.sep) {
          const hr = document.createElement("div");
          hr.className = "wb-ctx-sep";
          menu.appendChild(hr);
          return;
        }
        const btn = document.createElement("button");
        btn.className = "wb-ctx-item" + (it.danger ? " danger" : "");
        const checkMark =
          it.checked === true ? "☑ " : it.checked === false ? "☐ " : "";
        btn.textContent = checkMark + it.label;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          closeContextMenu();
          if (it.action) it.action();
        });
        menu.appendChild(btn);
      });
      menu.style.display = "flex";
      const mw = menu.offsetWidth || 210;
      const mh = menu.offsetHeight || 220;
      const left = Math.min(window.innerWidth - mw - 8, Math.max(8, x));
      const top = Math.min(window.innerHeight - mh - 8, Math.max(8, y));
      menu.style.left = left + "px";
      menu.style.top = top + "px";
    }

    function closeModal() {
      if (modalEl) modalEl.style.display = "none";
    }

    function openModal(title, bodyHtml, onSave) {
      if (!modalEl) {
        modalEl = document.createElement("div");
        modalEl.className = "modal-backdrop";
        modalEl.innerHTML = `
          <div class="modal-box" style="width:460px;max-width:92vw">
            <div class="modal-hdr">
              <span id="wbModalTitle">配置控件</span>
              <button class="btn btn-icon" id="wbModalClose">✕</button>
            </div>
            <div class="modal-body" id="wbModalBody" style="padding:12px;display:flex;flex-direction:column;gap:10px"></div>
            <div style="padding:10px 12px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px">
              <button class="btn" id="wbModalCancel">取消</button>
              <button class="btn btn-primary" id="wbModalOk">保存</button>
            </div>
          </div>`;
        document.body.appendChild(modalEl);
        modalEl.querySelector("#wbModalClose").onclick = closeModal;
        modalEl.querySelector("#wbModalCancel").onclick = closeModal;
      }
      modalEl.querySelector("#wbModalTitle").textContent = title;
      const body = modalEl.querySelector("#wbModalBody");
      body.innerHTML = bodyHtml;
      modalEl.querySelector("#wbModalOk").onclick = () => {
        if (onSave) onSave(body);
        closeModal();
      };
      modalEl.style.display = "flex";
    }

    function getAllAvailableChannels() {
      const prof = getProfile();
      const map = new Map();
      if (prof && Array.isArray(prof.channels)) {
        prof.channels.forEach((c) => {
          map.set(`CH${c.index}`, {
            key: `CH${c.index}`,
            name: c.name || `CH${c.index}`,
            unit: c.unit || "",
            color: c.color || "#38BDF8",
          });
        });
      }
      if (lastViewport && Array.isArray(lastViewport.traces)) {
        lastViewport.traces.forEach((tr) => {
          if (!map.has(tr.key)) {
            map.set(tr.key, {
              key: tr.key,
              name: tr.label || tr.key,
              unit: "",
              color: tr.color || "#38BDF8",
            });
          }
        });
      }
      if (prof && Array.isArray(prof.math_channels)) {
        prof.math_channels.forEach((m) => {
          map.set(m.id, {
            key: m.id,
            name: `∑ ${m.name}`,
            unit: m.unit || "",
            color: m.color || "#EC4899",
          });
        });
      }
      return Array.from(map.values());
    }

    function addTile(type, gx, gy) {
      const page = getActivePage();
      if (!page) return;
      topZ += 1;
      const base = {
        id: uid("t"),
        type,
        x: clamp(Math.round(gx ?? 0), 0, GRID_COLS - 2),
        y: clamp(Math.round(gy ?? 0), 0, GRID_ROWS - 2),
        z: topZ,
      };
      let tile;
      if (type === "plot") {
        tile = {
          ...base,
          title: "自定义波形图",
          w: 6,
          h: 4,
          autoChannels: true,
          autoY: true,
          channels: ["CH0", "CH1"],
          plotStyle: "line",
          yMin: -10,
          yMax: 10,
        };
      } else if (type === "value") {
        tile = {
          ...base,
          title: "数值监视卡",
          w: 3,
          h: 2,
          channels: ["CH0", "CH1", "CH2", "CH3"],
        };
      } else if (type === "gauge") {
        tile = {
          ...base,
          title: "圆弧表盘",
          w: 2,
          h: 2,
          channel: "CH1",
          min: -1500,
          max: 1500,
          unit: "RPM",
          decimals: 1,
        };
      } else if (type === "slider") {
        tile = {
          ...base,
          title: "自定义滑条 (0x15)",
          w: 4,
          h: 2,
          cmdId: 0x15,
          min: -1000,
          max: 1000,
          step: 10,
          value: 0,
          unit: "",
        };
      } else if (type === "button") {
        tile = {
          ...base,
          title: "快捷指令按钮",
          w: 2,
          h: 1,
          cmdId: 0x05,
          value: 0,
          btnLabel: "电流零点校准 (0x05)",
          variant: "primary",
        };
      } else if (type === "mode_bar") {
        tile = {
          ...base,
          title: "模式切换（切模式必失能）",
          w: 4,
          h: 2,
        };
      } else if (type === "terminal") {
        tile = {
          ...base,
          title: "串口指令日志",
          w: 4,
          h: 3,
        };
      } else {
        return;
      }
      tile.x = clamp(tile.x, 0, GRID_COLS - tile.w);
      tile.y = clamp(tile.y, 0, GRID_ROWS - tile.h);
      page.tiles.push(tile);
      render();
      save();
      showToast(`已添加控件: ${tile.title}`);
    }

    function openChannelPickerModal(tile) {
      const all = getAllAvailableChannels();
      const hiddenSet = new Set(tile.hiddenChannels || []);
      const curSet = tile.autoChannels
        ? new Set(all.map((c) => c.key).filter((k) => !hiddenSet.has(k)))
        : new Set(tile.channels || []);
      const html = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
          <span class="tb-label">勾选要显示的通道（不勾选的隐藏，且不参与居中缩放）：</span>
          <div style="display:flex;gap:4px">
            <button type="button" class="btn" id="wbChSelAll" style="height:22px;padding:0 7px;font-size:11px">全选</button>
            <button type="button" class="btn" id="wbChSelNone" style="height:22px;padding:0 7px;font-size:11px">全不选</button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:6px;max-height:280px;overflow-y:auto;padding:4px">
          ${all
            .map(
              (c) => `<label style="display:flex;align-items:center;gap:6px;padding:4px 6px;border:1px solid var(--border);border-radius:4px;cursor:pointer">
                <input type="checkbox" value="${esc(c.key)}" ${curSet.has(c.key) ? "checked" : ""} />
                <span style="width:10px;height:10px;border-radius:50%;background:${esc(c.color)};flex-shrink:0"></span>
                <span class="mono" style="font-size:11px;color:var(--text-secondary)">${esc(c.key)}</span>
                <span style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.name)}</span>
              </label>`
            )
            .join("")}
        </div>`;
      openModal(`通道显示选择 — ${tile.title}`, html, (body) => {
        const picked = Array.from(body.querySelectorAll("input:checked")).map((i) => i.value);
        const pickedSet = new Set(picked);
        if (tile.type === "plot" && tile.autoChannels) {
          tile.hiddenChannels = all.map((c) => c.key).filter((k) => !pickedSet.has(k));
        } else {
          tile.channels = picked;
          tile.hiddenChannels = [];
        }
        render();
        save();
      });
      if (modalEl) {
        const bAll = modalEl.querySelector("#wbChSelAll");
        const bNone = modalEl.querySelector("#wbChSelNone");
        if (bAll) {
          bAll.onclick = () =>
            modalEl.querySelectorAll('#wbModalBody input[type="checkbox"]').forEach((c) => (c.checked = true));
        }
        if (bNone) {
          bNone.onclick = () =>
            modalEl.querySelectorAll('#wbModalBody input[type="checkbox"]').forEach((c) => (c.checked = false));
        }
      }
    }

    function openTileConfigModal(tile) {
      if (tile.type === "plot") {
        const html = `
          <div class="field-col"><span class="tb-label">标题</span><input type="text" id="wbcTitle" value="${esc(tile.title)}" /></div>
          <label style="display:flex;align-items:center;gap:6px"><input type="checkbox" id="wbcAutoCh" ${tile.autoChannels ? "checked" : ""} /><span>自适应通道（自动显示所有活跃串口通道）</span></label>
          <label style="display:flex;align-items:center;gap:6px"><input type="checkbox" id="wbcAutoY" ${tile.autoY ? "checked" : ""} /><span>自适应波形（动态 Y 轴）</span></label>
          <div class="form-grid-2">
            <div class="field-col"><span class="tb-label">固定 Y 下限</span><input type="number" id="wbcYmin" class="mono" step="any" value="${tile.yMin ?? -10}" /></div>
            <div class="field-col"><span class="tb-label">固定 Y 上限</span><input type="number" id="wbcYmax" class="mono" step="any" value="${tile.yMax ?? 10}" /></div>
          </div>`;
        openModal("配置波形图", html, (b) => {
          tile.title = b.querySelector("#wbcTitle").value.trim() || "波形图";
          tile.autoChannels = b.querySelector("#wbcAutoCh").checked;
          tile.autoY = b.querySelector("#wbcAutoY").checked;
          tile.yMin = parseFloat(b.querySelector("#wbcYmin").value) || -10;
          tile.yMax = parseFloat(b.querySelector("#wbcYmax").value) || 10;
          render();
          save();
        });
      } else if (tile.type === "slider") {
        const html = `
          <div class="field-col"><span class="tb-label">标题</span><input type="text" id="wbcTitle" value="${esc(tile.title)}" /></div>
          <div class="form-grid-2">
            <div class="field-col"><span class="tb-label">命令号 (HEX, 如 0x15)</span><input type="text" id="wbcCmd" class="mono" value="0x${(tile.cmdId || 0x15).toString(16).toUpperCase().padStart(2, "0")}" /></div>
            <div class="field-col"><span class="tb-label">单位</span><input type="text" id="wbcUnit" value="${esc(tile.unit || "")}" /></div>
            <div class="field-col"><span class="tb-label">最小值</span><input type="number" id="wbcMin" class="mono" step="any" value="${tile.min ?? 0}" /></div>
            <div class="field-col"><span class="tb-label">最大值</span><input type="number" id="wbcMax" class="mono" step="any" value="${tile.max ?? 100}" /></div>
            <div class="field-col"><span class="tb-label">步进 Step</span><input type="number" id="wbcStep" class="mono" step="any" value="${tile.step ?? 1}" /></div>
          </div>`;
        openModal("配置参数滑条", html, (b) => {
          tile.title = b.querySelector("#wbcTitle").value.trim() || "参数滑条";
          tile.cmdId = parseInt(b.querySelector("#wbcCmd").value.trim(), 16) || 0x15;
          tile.unit = b.querySelector("#wbcUnit").value.trim();
          tile.min = parseFloat(b.querySelector("#wbcMin").value) || 0;
          tile.max = parseFloat(b.querySelector("#wbcMax").value) || 100;
          tile.step = parseFloat(b.querySelector("#wbcStep").value) || 1;
          render();
          save();
        });
      } else if (tile.type === "button") {
        const html = `
          <div class="field-col"><span class="tb-label">按钮文字</span><input type="text" id="wbcLbl" value="${esc(tile.btnLabel || tile.title)}" /></div>
          <div class="form-grid-2">
            <div class="field-col"><span class="tb-label">命令号 (HEX, 如 0x54)</span><input type="text" id="wbcCmd" class="mono" value="0x${(tile.cmdId || 0x05).toString(16).toUpperCase().padStart(2, "0")}" /></div>
            <div class="field-col"><span class="tb-label">发送浮点值</span><input type="number" id="wbcVal" class="mono" step="any" value="${tile.value ?? 0}" /></div>
          </div>`;
        openModal("配置指令按钮", html, (b) => {
          const lbl = b.querySelector("#wbcLbl").value.trim() || "发送指令";
          tile.btnLabel = lbl;
          tile.title = lbl;
          tile.cmdId = parseInt(b.querySelector("#wbcCmd").value.trim(), 16) || 0x05;
          tile.value = parseFloat(b.querySelector("#wbcVal").value) || 0;
          render();
          save();
        });
      } else if (tile.type === "gauge") {
        const all = getAllAvailableChannels();
        const html = `
          <div class="field-col"><span class="tb-label">标题</span><input type="text" id="wbcTitle" value="${esc(tile.title)}" /></div>
          <div class="field-col"><span class="tb-label">绑定通道</span>
            <select id="wbcCh" class="mono">${all.map((c) => `<option value="${esc(c.key)}" ${tile.channel === c.key ? "selected" : ""}>${esc(c.key)} - ${esc(c.name)}</option>`).join("")}</select>
          </div>
          <div class="form-grid-2">
            <div class="field-col"><span class="tb-label">最小值</span><input type="number" id="wbcMin" class="mono" step="any" value="${tile.min ?? -100}" /></div>
            <div class="field-col"><span class="tb-label">最大值</span><input type="number" id="wbcMax" class="mono" step="any" value="${tile.max ?? 100}" /></div>
            <div class="field-col"><span class="tb-label">单位</span><input type="text" id="wbcUnit" value="${esc(tile.unit || "")}" /></div>
            <div class="field-col"><span class="tb-label">小数位</span><input type="number" id="wbcDec" class="mono" min="0" max="5" value="${tile.decimals ?? 1}" /></div>
          </div>`;
        openModal("配置圆弧表盘", html, (b) => {
          tile.title = b.querySelector("#wbcTitle").value.trim() || "表盘";
          tile.channel = b.querySelector("#wbcCh").value;
          tile.min = parseFloat(b.querySelector("#wbcMin").value) || 0;
          tile.max = parseFloat(b.querySelector("#wbcMax").value) || 100;
          tile.unit = b.querySelector("#wbcUnit").value.trim();
          tile.decimals = parseInt(b.querySelector("#wbcDec").value, 10) || 1;
          render();
          save();
        });
      } else if (tile.type === "value") {
        openChannelPickerModal(tile);
      } else {
        const name = window.prompt("重命名控件:", tile.title);
        if (name && name.trim()) {
          tile.title = name.trim();
          render();
          save();
        }
      }
    }

    function openTileContextMenu(tile, x, y, tileEl) {
      const page = getActivePage();
      const items = [];
      if (tile.type === "plot") {
        items.push({
          label: "自适应通道 (自动识别当前串口流)",
          checked: !!tile.autoChannels,
          action: () => {
            tile.autoChannels = !tile.autoChannels;
            render();
            save();
            showToast(tile.autoChannels ? "已开启：自适应通道" : "已关闭自适应通道（手动通道模式）");
          },
        });
        items.push({
          label: "自适应波形 (XY轴自动变化并居中)",
          checked: !!tile.autoY,
          action: () => {
            tile.autoY = !tile.autoY;
            if (tile.autoY) {
              tile.xMinCustom = null;
              tile.xMaxCustom = null;
            }
            render();
            save();
            showToast(tile.autoY ? "已开启：XY 双轴自适应居中" : "已关闭自适应波形（手动缩放模式）");
          },
        });
        items.push({ sep: true });
        items.push({
          label: "通道显示选择…（勾选显隐）",
          action: () => openChannelPickerModal(tile),
        });
        items.push({
          label: "立即居中复位 (Fit XY)",
          action: () => {
            tile.autoY = true;
            tile.xMinCustom = null;
            tile.xMaxCustom = null;
            render();
            save();
          },
        });
        items.push({
          label: "保存全部串口数据 CSV…",
          action: () => {
            if (exportAllCsv) exportAllCsv();
          },
        });
        items.push({
          label: "设置固定 Y 刻度…",
          action: () => {
            const cur = `${tile.yMin ?? -10}, ${tile.yMax ?? 10}`;
            const raw = window.prompt("输入固定 Y 轴范围 (格式: 最小值, 最大值):", cur);
            if (!raw) return;
            const parts = raw.split(/[,，\s]+/).map(Number);
            if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[1] > parts[0]) {
              tile.yMin = parts[0];
              tile.yMax = parts[1];
              tile.autoY = false;
              render();
              save();
            }
          },
        });
        items.push({
          label: `绘图样式: ${tile.plotStyle === "linedot" ? "切换为纯线图" : "切换为点线图"}`,
          action: () => {
            tile.plotStyle = tile.plotStyle === "linedot" ? "line" : "linedot";
            renderPlotTile(tile, tileEl);
            save();
          },
        });
        items.push({
          label: "导出本图 PNG 截图",
          action: () => {
            const cvs = tileEl && tileEl.querySelector("canvas");
            if (!cvs) return;
            const a = document.createElement("a");
            a.download = `${tile.title || "plot"}.png`;
            a.href = cvs.toDataURL("image/png");
            a.click();
            showToast("已导出本图 PNG");
          },
        });
        items.push({ sep: true });
      }

      items.push({
        label: "配置控件属性…",
        action: () => openTileConfigModal(tile),
      });
      items.push({
        label: "复制控件",
        action: () => {
          topZ += 1;
          const copy = JSON.parse(JSON.stringify(tile));
          copy.id = uid("t");
          copy.x = clamp(tile.x + 1, 0, GRID_COLS - tile.w);
          copy.y = clamp(tile.y + 1, 0, GRID_ROWS - tile.h);
          copy.z = topZ;
          page.tiles.push(copy);
          render();
          save();
        },
      });
      items.push({
        label: "删除控件",
        danger: true,
        action: () => {
          page.tiles = page.tiles.filter((t) => t.id !== tile.id);
          render();
          save();
        },
      });

      showContextMenu(x, y, items);
    }

    function openBlankContextMenu(e, gridEl) {
      const rect = gridEl.getBoundingClientRect();
      const gx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * GRID_COLS;
      const gy = ((e.clientY - rect.top) / Math.max(1, rect.height)) * GRID_ROWS;
      showContextMenu(e.clientX, e.clientY, [
        { label: "+ 添加实时波形图 (Plot)", action: () => addTile("plot", gx, gy) },
        { label: "+ 添加数值监视卡 (Value)", action: () => addTile("value", gx, gy) },
        { label: "+ 添加圆弧表盘 (Gauge)", action: () => addTile("gauge", gx, gy) },
        { sep: true },
        { label: "+ 添加参数滑条 (Slider)", action: () => addTile("slider", gx, gy) },
        { label: "+ 添加快捷指令按钮 (Button)", action: () => addTile("button", gx, gy) },
        { label: "+ 添加模式切换组 (Mode Bar)", action: () => addTile("mode_bar", gx, gy) },
        { label: "+ 添加串口日志窗 (Terminal)", action: () => addTile("terminal", gx, gy) },
        { sep: true },
        {
          label: "重置为 4310 默认工作台",
          danger: true,
          action: () => {
            if (!window.confirm("确定将当前工作台重置为 4310 默认布局？")) return;
            const prof = getProfile();
            prof.workbench_pages = createDefaultPages();
            activePageId = prof.workbench_pages[0].id;
            render();
            save();
          },
        },
      ]);
    }

    function bindDragAndResize(tile, tileEl, gridEl) {
      const hdr = tileEl.querySelector(".wb-tile-hdr");
      const resizer = tileEl.querySelector(".wb-tile-resize");

      tileEl.addEventListener("mousedown", () => {
        topZ += 1;
        tile.z = topZ;
        tileEl.style.zIndex = String(topZ);
      });

      if (hdr) {
        hdr.addEventListener("mousedown", (e) => {
          if (e.button !== 0 || e.target.closest("button,input,select")) return;
          e.preventDefault();
          const rect = gridEl.getBoundingClientRect();
          const cellW = rect.width / GRID_COLS;
          const cellH = rect.height / GRID_ROWS;
          const startX = e.clientX;
          const startY = e.clientY;
          const origX = tile.x;
          const origY = tile.y;
          gridEl.classList.add("is-editing");

          const onMove = (ev) => {
            const dx = Math.round((ev.clientX - startX) / cellW);
            const dy = Math.round((ev.clientY - startY) / cellH);
            tile.x = clamp(origX + dx, 0, GRID_COLS - tile.w);
            tile.y = clamp(origY + dy, 0, GRID_ROWS - tile.h);
            applyTileGeom(tile, tileEl);
          };
          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            gridEl.classList.remove("is-editing");
            save();
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        });
      }

      if (resizer) {
        resizer.addEventListener("mousedown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          const rect = gridEl.getBoundingClientRect();
          const cellW = rect.width / GRID_COLS;
          const cellH = rect.height / GRID_ROWS;
          const startX = e.clientX;
          const startY = e.clientY;
          const origW = tile.w;
          const origH = tile.h;
          gridEl.classList.add("is-editing");

          const onMove = (ev) => {
            const dw = Math.round((ev.clientX - startX) / cellW);
            const dh = Math.round((ev.clientY - startY) / cellH);
            tile.w = clamp(origW + dw, 2, GRID_COLS - tile.x);
            tile.h = clamp(origH + dh, 1, GRID_ROWS - tile.y);
            applyTileGeom(tile, tileEl);
            if (tile.type === "plot") renderPlotTile(tile, tileEl);
          };
          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            gridEl.classList.remove("is-editing");
            if (tile.type === "plot") renderPlotTile(tile, tileEl);
            save();
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        });
      }
    }

    function applyTileGeom(tile, el) {
      el.style.left = `calc(${(tile.x / GRID_COLS) * 100}% + 3px)`;
      el.style.top = `calc(${(tile.y / GRID_ROWS) * 100}% + 3px)`;
      el.style.width = `calc(${(tile.w / GRID_COLS) * 100}% - 6px)`;
      el.style.height = `calc(${(tile.h / GRID_ROWS) * 100}% - 6px)`;
      el.style.zIndex = String(tile.z || 1);
    }

    function getCandidateTracesForPlot(tile, vp) {
      if (!vp || !Array.isArray(vp.traces)) return [];
      if (tile.autoChannels) {
        return vp.traces.filter((t) => t.key.startsWith("CH"));
      }
      const wanted = new Set(tile.channels || []);
      return vp.traces.filter((t) => wanted.has(t.key));
    }

    function selectTracesForPlot(tile, vp) {
      const candidates = getCandidateTracesForPlot(tile, vp);
      const hidden = new Set(tile.hiddenChannels || []);
      return {
        all: candidates,
        visible: candidates.filter((t) => !hidden.has(t.key)),
        hidden,
      };
    }

    function renderPlotTile(tile, tileEl) {
      const cvs = tileEl.querySelector("canvas");
      const legEl = tileEl.querySelector(".wb-plot-legend");
      if (!cvs) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(40, cvs.clientWidth || 40);
      const h = Math.max(40, cvs.clientHeight || 40);
      if (cvs.width !== Math.floor(w * dpr) || cvs.height !== Math.floor(h * dpr)) {
        cvs.width = Math.floor(w * dpr);
        cvs.height = Math.floor(h * dpr);
      }
      const ctx = cvs.getContext("2d", { alpha: false });
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const tc = themeColors();
      ctx.fillStyle = tc.canvas;
      ctx.fillRect(0, 0, w, h);

      const padL = 52;
      const padR = 12;
      const padT = 10;
      const padB = 22;
      const pw = Math.max(10, w - padL - padR);
      const ph = Math.max(10, h - padT - padB);

      const vp = lastViewport;
      const { all: allTraces, visible: traces, hidden } = selectTracesForPlot(tile, vp);

      const fbTMin = vp ? vp.view_t_min : 0;
      const fbTMax = vp ? Math.max(vp.view_t_max, fbTMin + 0.01) : 5;

      let tMin, tMax, yMin, yMax;
      if (tile.autoY) {
        // XY 双轴自适应：窗口放大缩小都会自动重新计算 XY 范围，保证曲线始终居中
        const bounds = computeAutoXY(traces, fbTMin, fbTMax);
        tMin = bounds.xMin;
        tMax = bounds.xMax;
        yMin = bounds.yMin;
        yMax = bounds.yMax;
        tile._lastBounds = bounds;
      } else {
        tMin = Number.isFinite(tile.xMinCustom) ? tile.xMinCustom : fbTMin;
        tMax = Number.isFinite(tile.xMaxCustom) && tile.xMaxCustom > tMin ? tile.xMaxCustom : fbTMax;
        yMin = Number.isFinite(tile.yMin) ? tile.yMin : -10;
        yMax = Number.isFinite(tile.yMax) && tile.yMax > yMin ? tile.yMax : 10;
        tile._lastBounds = { xMin: tMin, xMax: tMax, yMin, yMax };
      }

      // Grid & axes (刻度密度随当前窗口像素宽高自动变化)
      ctx.strokeStyle = tc.gridMajor;
      ctx.lineWidth = 1;
      ctx.font = '10.5px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = tc.textSec;

      const yStep = niceStep(yMax - yMin, Math.max(3, Math.floor(ph / 40)));
      const yStart = Math.ceil(yMin / yStep) * yStep;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (let yv = yStart; yv <= yMax + yStep * 0.001; yv += yStep) {
        const py = padT + ph - ((yv - yMin) / (yMax - yMin)) * ph;
        if (py < padT - 2 || py > padT + ph + 2) continue;
        ctx.beginPath();
        ctx.moveTo(padL, py);
        ctx.lineTo(padL + pw, py);
        ctx.stroke();
        ctx.fillText(fmtNum(yv, yStep < 0.1 ? 3 : yStep < 1 ? 2 : 1), padL - 5, py);
      }

      const xStep = niceStep(tMax - tMin, Math.max(3, Math.floor(pw / 82)));
      const xStart = Math.ceil(tMin / xStep) * xStep;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      for (let xv = xStart; xv <= tMax + xStep * 0.001; xv += xStep) {
        const px = padL + ((xv - tMin) / (tMax - tMin)) * pw;
        if (px < padL - 2 || px > padL + pw + 2) continue;
        ctx.beginPath();
        ctx.moveTo(px, padT);
        ctx.lineTo(px, padT + ph);
        ctx.stroke();
        ctx.fillText(xv.toFixed(xStep < 0.1 ? 2 : 1) + "s", px, padT + ph + 4);
      }

      // Plot border
      ctx.strokeStyle = tc.border;
      ctx.strokeRect(padL, padT, pw, ph);

      // Clip & draw traces
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, pw, ph);
      ctx.clip();

      const drawDots = tile.plotStyle === "linedot";
      for (const tr of traces) {
        if (!tr.t || !tr.y || tr.t.length === 0) continue;
        const g = Number.isFinite(tr.gain) ? tr.gain : 1.0;
        ctx.strokeStyle = tr.color || "#38BDF8";
        ctx.fillStyle = tr.color || "#38BDF8";
        ctx.lineWidth = tr.width || 1.5;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < tr.t.length; i++) {
          const tv = tr.t[i];
          const yv = tr.y[i] * g;
          if (!Number.isFinite(yv)) {
            started = false;
            continue;
          }
          const px = padL + ((tv - tMin) / (tMax - tMin)) * pw;
          const py = padT + ph - ((yv - yMin) / (yMax - yMin)) * ph;
          if (!started) {
            ctx.moveTo(px, py);
            started = true;
          } else {
            ctx.lineTo(px, py);
          }
        }
        ctx.stroke();
        if (drawDots && tr.t.length <= 600) {
          for (let i = 0; i < tr.t.length; i++) {
            const yv = tr.y[i] * g;
            if (!Number.isFinite(yv)) continue;
            const px = padL + ((tr.t[i] - tMin) / (tMax - tMin)) * pw;
            const py = padT + ph - ((yv - yMin) / (yMax - yMin)) * ph;
            ctx.fillRect(px - 1.5, py - 1.5, 3, 3);
          }
        }
      }

      // Hover crosshair
      const hv = hoverState.get(tile.id);
      if (hv && hv.xPx >= padL && hv.xPx <= padL + pw) {
        ctx.strokeStyle = "rgba(230,231,235,0.35)";
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(hv.xPx, padT);
        ctx.lineTo(hv.xPx, padT + ph);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();

      if (traces.length === 0) {
        ctx.fillStyle = tc.textSec;
        ctx.font = '12px "Segoe UI", sans-serif';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(
          allTraces.length > 0
            ? "当前通道均已隐藏 — 点击上方图例或右键勾选显示"
            : "等待串口波形数据…（右键可开关 XY 自适应居中 / 通道选择）",
          padL + pw / 2,
          padT + ph / 2
        );
      }

      // Clickable Legend bar (点击任意通道一键开关显隐)
      if (legEl) {
        const vals = (vp && vp.channel_vals) || {};
        legEl.innerHTML = allTraces
          .map((tr) => {
            const isOff = hidden.has(tr.key);
            const v = vals[tr.key];
            const vs = Number.isFinite(v) ? fmtNum(v, 2) : "--";
            return `<button type="button" class="wb-leg-chip ${isOff ? "is-hidden" : ""}" data-toggle-ch="${esc(tr.key)}" title="点击切换 ${esc(tr.label)} 显示/隐藏"><i style="background:${esc(tr.color)}"></i><span>${esc(tr.label)}</span><strong class="mono">${vs}</strong></button>`;
          })
          .join("");
        legEl.querySelectorAll("[data-toggle-ch]").forEach((btn) => {
          btn.onclick = (e) => {
            e.stopPropagation();
            const k = btn.dataset.toggleCh;
            const set = new Set(tile.hiddenChannels || []);
            if (set.has(k)) set.delete(k);
            else set.add(k);
            tile.hiddenChannels = Array.from(set);
            renderPlotTile(tile, tileEl);
            save();
          };
        });
      }
    }

    function renderGaugeTile(tile, tileEl) {
      const cvs = tileEl.querySelector("canvas");
      if (!cvs) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(40, cvs.clientWidth || 40);
      const h = Math.max(40, cvs.clientHeight || 40);
      if (cvs.width !== Math.floor(w * dpr) || cvs.height !== Math.floor(h * dpr)) {
        cvs.width = Math.floor(w * dpr);
        cvs.height = Math.floor(h * dpr);
      }
      const ctx = cvs.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const tc = themeColors();
      const val =
        lastViewport && lastViewport.channel_vals
          ? Number(lastViewport.channel_vals[tile.channel])
          : NaN;
      const min = Number(tile.min ?? 0);
      const max = Number(tile.max ?? 100);
      const ratio = Number.isFinite(val) ? clamp((val - min) / Math.max(1e-6, max - min), 0, 1) : 0;

      const cx = w / 2;
      const cy = h * 0.58;
      const r = Math.max(18, Math.min(w * 0.42, h * 0.46));
      const a0 = Math.PI * 0.75;
      const a1 = Math.PI * 2.25;

      ctx.lineWidth = Math.max(6, r * 0.16);
      ctx.lineCap = "round";
      ctx.strokeStyle = tc.gridMajor;
      ctx.beginPath();
      ctx.arc(cx, cy, r, a0, a1);
      ctx.stroke();

      ctx.strokeStyle = tc.accent;
      ctx.beginPath();
      ctx.arc(cx, cy, r, a0, a0 + (a1 - a0) * ratio);
      ctx.stroke();

      ctx.fillStyle = tc.text;
      ctx.font = `700 ${Math.max(13, Math.round(r * 0.36))}px "JetBrains Mono", Consolas, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(Number.isFinite(val) ? val.toFixed(tile.decimals ?? 1) : "--", cx, cy);

      ctx.fillStyle = tc.textSec;
      ctx.font = '11px "Segoe UI", sans-serif';
      ctx.fillText(tile.unit || tile.channel || "", cx, cy + r * 0.45);
    }

    function renderValueTile(tile, tileEl) {
      const box = tileEl.querySelector(".wb-val-grid");
      if (!box) return;
      const prof = getProfile();
      const vals = (lastViewport && lastViewport.channel_vals) || {};
      const chMap = new Map();
      if (prof && Array.isArray(prof.channels)) {
        prof.channels.forEach((c) => chMap.set(`CH${c.index}`, c));
      }
      box.innerHTML = (tile.channels || [])
        .map((k) => {
          const meta = chMap.get(k);
          const name = meta ? meta.name : k;
          const unit = meta ? meta.unit : "";
          const col = meta ? meta.color : "#38BDF8";
          const v = vals[k];
          const vs = Number.isFinite(v) ? v.toFixed(meta ? meta.decimals : 2) : "--";
          return `<div class="wb-val-item">
            <div class="wb-val-lbl"><i style="background:${esc(col)}"></i><span>${esc(name)}</span></div>
            <div class="wb-val-num mono">${vs}<small>${esc(unit)}</small></div>
          </div>`;
        })
        .join("");
    }

    function buildTileElement(tile, gridEl) {
      const el = document.createElement("div");
      el.className = `wb-tile wb-tile-${tile.type}`;
      el.dataset.tileId = tile.id;
      applyTileGeom(tile, el);

      let badges = "";
      if (tile.type === "plot") {
        badges = `
          <span class="wb-badge ${tile.autoChannels ? "on" : ""}" title="右键切换自适应通道">${tile.autoChannels ? "自适应通道" : "手动通道"}</span>
          <span class="wb-badge ${tile.autoY ? "on" : ""}" title="右键切换自适应波形(动态Y)">${tile.autoY ? "自适应波形" : "固定Y"}</span>`;
      }

      el.innerHTML = `
        <div class="wb-tile-hdr">
          <span class="wb-tile-title">${esc(tile.title)}</span>
          <div class="wb-tile-badges">${badges}</div>
          <button class="wb-tile-menu-btn" title="右键或点击打开配置菜单">⋮</button>
        </div>
        <div class="wb-tile-body"></div>
        <div class="wb-tile-resize" title="拖动调整大小"></div>`;

      const body = el.querySelector(".wb-tile-body");

      if (tile.type === "plot") {
        body.innerHTML = `
          <div class="wb-plot-legend"></div>
          <div class="wb-plot-wrap"><canvas></canvas></div>`;
        const wrap = body.querySelector(".wb-plot-wrap");
        const cvs = body.querySelector("canvas");
        if (tileResizeObserver && wrap) {
          wrap._wbTile = tile;
          wrap._wbTileEl = el;
          tileResizeObserver.observe(wrap);
        }
        cvs.addEventListener("wheel", (e) => {
          e.preventDefault();
          const b = tile._lastBounds || { xMin: 0, xMax: 5, yMin: -1, yMax: 1 };
          const factor = e.deltaY > 0 ? 1.18 : 0.85;
          tile.autoY = false;
          if (!e.shiftKey) {
            const xm = (b.xMin + b.xMax) / 2;
            const xh = Math.max(1e-4, (b.xMax - b.xMin) / 2) * factor;
            tile.xMinCustom = xm - xh;
            tile.xMaxCustom = xm + xh;
          }
          if (!e.altKey) {
            const ym = (b.yMin + b.yMax) / 2;
            const yh = Math.max(1e-4, (b.yMax - b.yMin) / 2) * factor;
            tile.yMin = ym - yh;
            tile.yMax = ym + yh;
          }
          render();
          save();
        });
        cvs.addEventListener("dblclick", () => {
          tile.autoY = true;
          tile.xMinCustom = null;
          tile.xMaxCustom = null;
          render();
          save();
          showToast("已恢复 XY 双轴自适应居中");
        });
        cvs.addEventListener("mousemove", (e) => {
          const r = cvs.getBoundingClientRect();
          hoverState.set(tile.id, { xPx: e.clientX - r.left });
          renderPlotTile(tile, el);
        });
        cvs.addEventListener("mouseleave", () => {
          hoverState.delete(tile.id);
          renderPlotTile(tile, el);
        });
      } else if (tile.type === "value") {
        body.innerHTML = `<div class="wb-val-grid"></div>`;
      } else if (tile.type === "gauge") {
        body.innerHTML = `<div class="wb-gauge-wrap"><canvas></canvas></div>`;
      } else if (tile.type === "slider") {
        const min = tile.min ?? 0;
        const max = tile.max ?? 100;
        const step = tile.step ?? 1;
        const val = tile.value ?? 0;
        body.innerHTML = `
          <div class="wb-slider-box">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
              <span class="mono tb-label">CMD 0x${(tile.cmdId || 0x15).toString(16).toUpperCase().padStart(2, "0")}</span>
              <div style="display:flex;align-items:center;gap:5px">
                <input type="number" class="mono wb-sl-num" value="${val}" min="${min}" max="${max}" step="${step}" style="width:74px" />
                <span class="tb-label">${esc(tile.unit || "")}</span>
                <button class="btn wb-sl-zero" style="height:22px;padding:0 7px;font-size:11px">归零</button>
              </div>
            </div>
            <input type="range" class="wb-sl-rng" min="${min}" max="${max}" step="${step}" value="${val}" style="width:100%;accent-color:var(--accent)" />
          </div>`;
        const rng = body.querySelector(".wb-sl-rng");
        const num = body.querySelector(".wb-sl-num");
        const btnZero = body.querySelector(".wb-sl-zero");
        const commit = (v) => {
          let n = clamp(parseFloat(v) || 0, min, max);
          if (tile.cmdId === 0x20 || tile.cmdId === 0x21 || tile.cmdId === 0x68) {
            n = clamp(n, -1.5, 1.5);
          }
          tile.value = n;
          rng.value = String(n);
          num.value = String(n);
          if (sendFocCmd) sendFocCmd(tile.cmdId, n, tile.title);
        };
        rng.addEventListener("input", () => (num.value = rng.value));
        rng.addEventListener("change", () => commit(rng.value));
        num.addEventListener("keydown", (e) => {
          if (e.key === "Enter") commit(num.value);
        });
        btnZero.addEventListener("click", () => commit(0));
      } else if (tile.type === "button") {
        body.innerHTML = `
          <div style="padding:6px;height:100%;display:flex;align-items:center">
            <button class="btn btn-primary wb-cmd-btn" style="width:100%;height:100%;font-size:12.5px">${esc(tile.btnLabel || tile.title)}</button>
          </div>`;
        body.querySelector(".wb-cmd-btn").addEventListener("click", () => {
          if (sendFocCmd) sendFocCmd(tile.cmdId || 0x05, tile.value || 0, tile.btnLabel || tile.title);
        });
      } else if (tile.type === "mode_bar") {
        const modes = [
          { cmd: 0x03, lbl: "IDLE", grp: null },
          { cmd: 0x04, lbl: "V/F", grp: 0 },
          { cmd: 0x63, lbl: "I/F", grp: 1 },
          { cmd: 0x07, lbl: "电流环", grp: 2 },
          { cmd: 0x08, lbl: "速度环", grp: 3 },
          { cmd: 0x09, lbl: "位置环", grp: 4 },
          { cmd: 0x66, lbl: "无感", grp: 5 },
          { cmd: 0x54, lbl: "一键标定", grp: 6 },
        ];
        body.innerHTML = `<div class="wb-mode-grid">
          ${modes
            .map(
              (m) =>
                `<button class="btn wb-mode-item" data-cmd="${m.cmd}" data-grp="${m.grp ?? ""}">${m.lbl}</button>`
            )
            .join("")}
        </div>`;
        body.querySelectorAll(".wb-mode-item").forEach((b) => {
          b.addEventListener("click", async () => {
            const cmd = parseInt(b.dataset.cmd, 10);
            const grp = b.dataset.grp !== "" ? parseInt(b.dataset.grp, 10) : null;
            if (cmd === 0x54 && !window.confirm("一键标定会驱动电机旋转，请确认空载安全！继续？")) return;
            if (sendFocCmd) await sendFocCmd(cmd, cmd === 0x54 ? 1 : 0, b.textContent);
            if (grp !== null && switchVofaGroup) await switchVofaGroup(grp, true);
          });
        });
      } else if (tile.type === "terminal") {
        body.innerHTML = `<div class="wb-term-box mono">实时指令与串口文本将显示在「终端」页，此处可右键快速添加指令控件。</div>`;
      }

      // Context menu trigger (right-click anywhere on tile OR click ⋮ button)
      el.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openTileContextMenu(tile, e.clientX, e.clientY, el);
      });
      el.querySelector(".wb-tile-menu-btn").addEventListener("click", (e) => {
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        openTileContextMenu(tile, r.left, r.bottom + 4, el);
      });

      bindDragAndResize(tile, el, gridEl);
      return el;
    }

    function renderTabs() {
      const bar = document.getElementById("wbPageTabs");
      if (!bar) return;
      const pages = ensurePages();
      bar.innerHTML = pages
        .map(
          (p) =>
            `<button class="wb-page-tab ${p.id === activePageId ? "active" : ""}" data-wb-page="${esc(p.id)}">${esc(p.name)}</button>`
        )
        .join("");
      bar.querySelectorAll("[data-wb-page]").forEach((btn) => {
        btn.addEventListener("click", () => {
          activePageId = btn.dataset.wbPage;
          render();
        });
        btn.addEventListener("dblclick", () => {
          const pg = pages.find((x) => x.id === btn.dataset.wbPage);
          if (!pg) return;
          const nn = window.prompt("重命名工作台页面:", pg.name);
          if (nn && nn.trim()) {
            pg.name = nn.trim();
            renderTabs();
            save();
          }
        });
      });
    }

    function render() {
      renderTabs();
      const gridEl = document.getElementById("wbGridCanvas");
      if (!gridEl) return;
      const page = getActivePage();
      gridEl.innerHTML = "";
      if (!page) return;
      page.tiles.forEach((tile) => {
        const el = buildTileElement(tile, gridEl);
        gridEl.appendChild(el);
      });
      refreshData(lastViewport);
    }

    function refreshData(vp) {
      if (vp) lastViewport = vp;
      const gridEl = document.getElementById("wbGridCanvas");
      if (!gridEl) return;
      const page = getActivePage();
      if (!page) return;
      for (const tile of page.tiles) {
        const el = gridEl.querySelector(`[data-tile-id="${tile.id}"]`);
        if (!el) continue;
        if (tile.type === "plot") renderPlotTile(tile, el);
        else if (tile.type === "gauge") renderGaugeTile(tile, el);
        else if (tile.type === "value") renderValueTile(tile, el);
      }
    }

    function initDom() {
      if (typeof ResizeObserver !== "undefined" && !tileResizeObserver) {
        tileResizeObserver = new ResizeObserver((entries) => {
          for (const ent of entries) {
            const el = ent.target;
            if (el._wbTile && el._wbTileEl) {
              renderPlotTile(el._wbTile, el._wbTileEl);
            }
          }
        });
      }

      const gridEl = document.getElementById("wbGridCanvas");
      if (gridEl) {
        gridEl.addEventListener("contextmenu", (e) => {
          if (e.target.closest(".wb-tile")) return;
          e.preventDefault();
          openBlankContextMenu(e, gridEl);
        });
      }

      const btnAddPage = document.getElementById("btnWbAddPage");
      if (btnAddPage) {
        btnAddPage.addEventListener("click", () => {
          const pages = ensurePages();
          const p = {
            id: uid("wb"),
            name: `工作台 ${pages.length + 1}`,
            tiles: [
              {
                id: uid("t"),
                type: "plot",
                title: "实时波形图",
                x: 0,
                y: 0,
                w: 8,
                h: 6,
                z: 1,
                autoChannels: true,
                autoY: true,
                channels: [],
                plotStyle: "line",
                yMin: -10,
                yMax: 10,
              },
            ],
          };
          pages.push(p);
          activePageId = p.id;
          render();
          save();
        });
      }

      const btnDelPage = document.getElementById("btnWbDelPage");
      if (btnDelPage) {
        btnDelPage.addEventListener("click", () => {
          const pages = ensurePages();
          if (pages.length <= 1) {
            showToast("至少保留 1 个工作台页面");
            return;
          }
          if (!window.confirm("确定删除当前工作台页面？")) return;
          const prof = getProfile();
          prof.workbench_pages = pages.filter((p) => p.id !== activePageId);
          activePageId = prof.workbench_pages[0].id;
          render();
          save();
        });
      }

      const btnAddPlot = document.getElementById("btnWbQuickAddPlot");
      if (btnAddPlot) btnAddPlot.addEventListener("click", () => addTile("plot", 0, 0));

      const btnAddSlider = document.getElementById("btnWbQuickAddSlider");
      if (btnAddSlider) btnAddSlider.addEventListener("click", () => addTile("slider", 8, 0));

      const btnAddBtn = document.getElementById("btnWbQuickAddBtn");
      if (btnAddBtn) btnAddBtn.addEventListener("click", () => addTile("button", 8, 2));

      const btnSaveAll = document.getElementById("btnWbSaveAllCsv");
      if (btnSaveAll && exportAllCsv) btnSaveAll.addEventListener("click", () => exportAllCsv());

      const btnPrint = document.getElementById("btnWbPrint");
      if (btnPrint) btnPrint.addEventListener("click", () => window.print());

      window.addEventListener("resize", () => refreshData(lastViewport));
    }

    return {
      initDom,
      render,
      refreshData,
    };
  }

  window.SynexWorkbench = {
    createWorkbenchController,
  };
})();
