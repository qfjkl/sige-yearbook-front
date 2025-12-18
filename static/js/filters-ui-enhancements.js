/* filters-ui-enhancements.compat.v4.js
 *
 * Backward-compatible upgrade of your existing Value Picker + table filters integration.
 *
 * Keeps the same required DOM ids (already used by your index.html):
 *   #valuePickerModal, #valuePickerSearch, #valuePickerList, #valuePickerMeta,
 *   #valuePickerSelectedCount, #valuePickerLoadMore, #valuePickerClear,
 *   #valuePickerSelect, #valuePickerSelectAll, #valuePickerSelectNone
 *
 * Adds:
 * - Single-select vs multi-select
 * - Optional custom/manual values (auto-injected into the modal UI, no HTML change required)
 * - Table mode operator set aligned with requirements:
 *     =, !=, >=, >, <, <=, IS NULL, IS NOT NULL, STARTS_WITH, ENDS_WITH
 *   with numeric operators shown only for integer-like columns.
 *
 * Notes:
 * - We still infer IN/NOT IN from multi-selection when compiling elsewhere.
 * - Table mode value-input stays readOnly and uses the Value Picker Modal.
 * - If the user clicks value without selecting a column, we redirect to your existing autocomplete modal.
 */

(function () {
  "use strict";

  const FilterUtils = window.FilterUtils;
  if (!FilterUtils) {
    console.error("FilterUtils not found. Ensure filters-utils.js is loaded before filters-ui-enhancements.js");
    return;
  }

  // -------------------------
  // Helpers
  // -------------------------
  function unwrapBrackets(s) {
    return FilterUtils.unwrapBrackets(s);
  }

  function splitTableColumn(tableDotCol) {
    const raw = unwrapBrackets(tableDotCol);
    const idx = raw.indexOf(".");
    if (idx < 1 || idx === raw.length - 1) return { table: "", col: "" };
    return { table: raw.slice(0, idx), col: raw.slice(idx + 1) };
  }

  function normalizeValue(v) {
    if (v === null || v === undefined) return "";
    return String(v);
  }

  function getColType(rawTableDotCol) {
    return FilterUtils.getColType(rawTableDotCol);
  }

  function operatorNeedsValue(op) {
    return FilterUtils.operatorNeedsValue(op);
  }

  function operatorIsSingleValue(op) {
    return FilterUtils.operatorIsSingleValue(op);
  }

  function cmpOptionsFor(type) {
    return FilterUtils.cmpOptionsFor(type, { notEqualValue: "<>" });
  }

  function safeText(s) {
    return String(s || "").replace(/[<>]/g, "");
  }

  function isNumericOp(op) {
    return FilterUtils.isNumericOp(op);
  }

  function isTextOp(op) {
    return FilterUtils.isTextOp(op);
  }

  // -------------------------
  // DOM elements (existing ids)
  // -------------------------
  const modalEl = document.getElementById("valuePickerModal");
  const searchEl = document.getElementById("valuePickerSearch");
  const listEl = document.getElementById("valuePickerList");
  const metaEl = document.getElementById("valuePickerMeta");
  const selectedCountEl = document.getElementById("valuePickerSelectedCount");
  const loadMoreBtn = document.getElementById("valuePickerLoadMore");
  const clearBtn = document.getElementById("valuePickerClear");
  const selectBtn = document.getElementById("valuePickerSelect") || document.getElementById("valuePickerApply");
  const selectAllBtn = document.getElementById("valuePickerSelectAll");
  const selectNoneBtn = document.getElementById("valuePickerSelectNone");
  const customTabBtn = document.getElementById("valuePickerTabCustomBtn");
  const listTabBtn = document.getElementById("valuePickerTabListBtn");

  let bsModal = null;
  if (modalEl && window.bootstrap) bsModal = bootstrap.Modal.getOrCreateInstance(modalEl, { backdrop: "static" });

  // -------------------------
  // Optional Custom UI (auto-injected)
  // -------------------------
  function ensureCustomUi() {
    if (!metaEl || !modalEl) return null;

    let wrap = document.getElementById("valuePickerCustomWrap");
    if (wrap) return wrap;

    wrap = document.createElement("div");
    wrap.id = "valuePickerCustomWrap";
    wrap.className = "mt-2 p-2 rounded-3 border bg-white";
    wrap.innerHTML = `
      <div class="d-flex flex-wrap gap-2 align-items-center">
        <div class="input-group input-group-sm" style="max-width: 560px;">
          <span class="input-group-text bg-white"><i class="bi bi-pencil"></i></span>
          <input id="valuePickerCustomInput" class="form-control" placeholder="Add a custom value..." autocomplete="off" />
          <button id="valuePickerCustomAdd" class="btn btn-outline-primary" type="button">Add</button>
        </div>
        <div class="text-muted small" id="valuePickerCustomHelp"></div>
      </div>
    `;
    metaEl.insertAdjacentElement("afterend", wrap);
    return wrap;
  }

  function setCustomHelp(text) {
    const h = document.getElementById("valuePickerCustomHelp");
    if (h) h.textContent = text || "";
  }

  // -------------------------
  // Service state
  // -------------------------
  const valuesCache = new Map(); // key -> Promise<string[]>

  const state = {
    column: "",            // TABLE.COL (no [[ ]])
    type: "",
    operator: "=",
    allowMulti: true,
    allowCustom: true,
    q: "",
    pageSize: 200,
    pageIndex: 0,
    selected: new Set(),
    manual: false,
    allValues: [],
    filteredValues: [],
    onSelect: null
  };

  function setSelectedCount() {
    if (selectedCountEl) selectedCountEl.textContent = String(state.selected.size);
  }

  function setMeta(text) {
    if (metaEl) metaEl.textContent = text || "";
  }

  function setLoading(isLoading) {
    if (!listEl) return;
    if (isLoading) listEl.innerHTML = '<div class="p-3 text-muted small">Loading…</div>';
  }

  function setCustomTabEnabled(enabled) {
    const on = !!enabled;
    if (customTabBtn) {
      customTabBtn.disabled = !on;
      customTabBtn.classList.toggle("disabled", !on);
      customTabBtn.setAttribute("aria-disabled", on ? "false" : "true");
      customTabBtn.tabIndex = on ? 0 : -1;
    }

    if (!on && listTabBtn && window.bootstrap && bootstrap.Tab) {
      try { bootstrap.Tab.getOrCreateInstance(listTabBtn).show(); } catch {}
    }
  }

  async function fetchAllValuesForColumn(columnKey) {
    const key = unwrapBrackets(columnKey);

    if (valuesCache.has(key)) return valuesCache.get(key);

    const p = (async () => {
      const { table, col } = splitTableColumn(key);
      if (!table || !col) throw new Error(`Invalid column '${key}'. Expected 'TABLE.COL'.`);

      const payload = { selectedAttributes: { [table]: [col] } };

      const res = await fetch("/get_var_values", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        throw new Error(`get_var_values failed (${res.status}). ${txt}`);
      }

      const data = await res.json();
      if (!Array.isArray(data)) throw new Error("get_var_values: expected JSON array response.");
      return data.map(normalizeValue);
    })();

    valuesCache.set(key, p);
    return p;
  }

  function applySearchAndPaging(resetPage = true) {
    if (resetPage) state.pageIndex = 0;

    const q = String(state.q || "").trim().toLowerCase();
    state.filteredValues = q
      ? state.allValues.filter(v => v.toLowerCase().includes(q))
      : state.allValues.slice();

    renderCurrentPage(false);
  }

  function toggleValue(value) {
    const v = normalizeValue(value);

    if (!state.allowMulti) {
      if (state.selected.has(v)) state.selected.clear();
      else { state.selected.clear(); state.selected.add(v); }
      setSelectedCount();
      renderCurrentPage(false);
      return;
    }

    if (state.selected.has(v)) state.selected.delete(v);
    else state.selected.add(v);
    setSelectedCount();
  }

  function renderCurrentPage(append) {
    if (!listEl) return;

    const end = (state.pageIndex + 1) * state.pageSize;
    const slice = state.filteredValues.slice(0, end);

    if (!append) listEl.innerHTML = "";

    if (!slice || slice.length === 0) {
      listEl.innerHTML = '<div class="p-3 text-muted small">No results.</div>';
      if (loadMoreBtn) loadMoreBtn.style.display = "none";
      return;
    }

    const frag = document.createDocumentFragment();
    for (const v of slice) {
      const value = normalizeValue(v);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "list-group-item list-group-item-action d-flex align-items-center gap-2";

      const input = document.createElement("input");
      input.type = state.allowMulti ? "checkbox" : "radio";
      input.className = "form-check-input m-0";
      input.checked = state.selected.has(value);
      if (!state.allowMulti) input.name = "vpRadio";

      const label = document.createElement("div");
      label.className = "flex-grow-1 text-start";
      label.textContent = value === "" ? "(empty)" : value;

      btn.appendChild(input);
      btn.appendChild(label);

      btn.addEventListener("click", (e) => {
        e.preventDefault();
        toggleValue(value);
        input.checked = state.selected.has(value);
      });

      frag.appendChild(btn);
    }

    listEl.appendChild(frag);

    const hasMore = state.filteredValues.length > slice.length;
    if (loadMoreBtn) loadMoreBtn.style.display = hasMore ? "inline-block" : "none";
  }

  function configureCustomUi() {
    if (!state.allowCustom) return;

    // ensureCustomUi();

    const op = String(state.operator || "=");
    const input = document.getElementById("valuePickerCustomInput");
    const addBtn = document.getElementById("valuePickerCustomAdd");

    if (!input || !addBtn) return;

    input.disabled = false;
    addBtn.disabled = false;

    if (isNumericOp(op)) {
      input.type = "number";
      input.step = "1";
      input.placeholder = "Enter an integer…";
      setCustomHelp("Numeric comparisons require an integer value.");
    } else if (isTextOp(op)) {
      input.type = "text";
      input.placeholder = "Enter text…";
      setCustomHelp(op === "STARTS_WITH" ? "Back-office: LIKE 'text%'" : "Back-office: LIKE '%text'");
    } else {
      input.type = "text";
      input.placeholder = "Add a custom value…";
      setCustomHelp("You may add a value not present in the list.");
    }

    if (!addBtn.dataset.bound) {
      addBtn.dataset.bound = "1";

      addBtn.addEventListener("click", () => {
        const v = String(input.value || "").trim();
        if (!v) return;

        if (isNumericOp(op) && !/^[-+]?\d+$/.test(v)) {
          alert("Enter a valid integer.");
          return;
        }

        state.manual = true;
        if (!state.allowMulti) state.selected.clear();
        state.selected.add(v);
        setSelectedCount();
        renderCurrentPage(false);
      });

      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          addBtn.click();
        }
      });
    }
  }

  async function openValuePicker(opts) {
    if (!modalEl || !bsModal) throw new Error("Value Picker Modal is missing in index.html.");

    state.column = unwrapBrackets(opts.column);
    state.type = opts.type || "";
    state.operator = String(opts.operator || "=");
    state.allowMulti = (typeof opts.allowMulti === "boolean") ? opts.allowMulti : true;
    state.allowCustom = (opts.allowCustom !== false);
    state.q = "";
    state.pageIndex = 0;
    state.selected = new Set(Array.isArray(opts.selectedValues) ? opts.selectedValues.map(String) : []);
    state.manual = false;
    state.onSelect = (typeof opts.onSelect === "function") ? opts.onSelect : null;

    if (searchEl) searchEl.value = "";
    setSelectedCount();
    setLoading(true);

    setMeta(`Column: ${state.column}   |   Operator: ${state.operator}`);

    // Bulk buttons for single-select
    if (selectAllBtn) selectAllBtn.disabled = !state.allowMulti;
    if (selectNoneBtn) selectNoneBtn.disabled = false;

    const needsValue = operatorNeedsValue(state.operator);
    setCustomTabEnabled(state.allowCustom && needsValue);
    if (state.allowCustom && needsValue) configureCustomUi();

    bsModal.show();

    state.allValues = await fetchAllValuesForColumn(state.column);
    applySearchAndPaging(true);
  }

  window.ValuePickerService = { open: openValuePicker };

  // -------------------------
  // Modal wiring
  // -------------------------
  let searchTimer = null;
  if (searchEl) {
    searchEl.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.q = String(searchEl.value || "");
        applySearchAndPaging(true);
      }, 180);
    });
  }

  if (loadMoreBtn) loadMoreBtn.addEventListener("click", () => {
    state.pageIndex += 1;
    renderCurrentPage(true);
  });

  if (clearBtn) clearBtn.addEventListener("click", () => {
    state.selected.clear();
    setSelectedCount();
    renderCurrentPage(false);
  });

  if (selectAllBtn) selectAllBtn.addEventListener("click", () => {
    if (!state.allowMulti) return;
    for (const v of state.filteredValues) state.selected.add(String(v));
    setSelectedCount();
    renderCurrentPage(false);
  });

  if (selectNoneBtn) selectNoneBtn.addEventListener("click", () => {
    state.selected.clear();
    setSelectedCount();
    renderCurrentPage(false);
  });

  if (selectBtn) selectBtn.addEventListener("click", () => {
    const values = Array.from(state.selected.values());
    if (state.onSelect) state.onSelect(values, { manual: state.manual });
    if (bsModal) bsModal.hide();
  });

  // -------------------------
  // Table Filters Integration
  // -------------------------
  function ensureScriptAutocompleteAPIs() {
    if (typeof autocompleteModal === "undefined") throw new Error("autocompleteModal not found. Ensure script.js is loaded.");
    if (typeof autocompleteModalInput === "undefined") throw new Error("autocompleteModalInput not found. Ensure script.js is loaded.");
    if (typeof showSuggestions !== "function") throw new Error("showSuggestions() not found. Ensure script.js is loaded.");
  }

  function openVariablePickerForTableInput(inputEl) {
    try {
      ensureScriptAutocompleteAPIs();
      // currentInput is defined in script.js (top-level let)
      // eslint-disable-next-line no-undef
      currentInput = inputEl;

      // eslint-disable-next-line no-undef
      autocompleteModalInput.value = unwrapBrackets(String(inputEl.value || "")).trim();
      // eslint-disable-next-line no-undef
      showSuggestions(autocompleteModalInput.value);
      // eslint-disable-next-line no-undef
      autocompleteModal.show();
    } catch (e) {
      console.error(e);
      inputEl.focus();
    }
  }

  function parseValuesFromInput(valueInput) {
    const rawJson = valueInput && valueInput.dataset ? valueInput.dataset.values : null;
    if (rawJson) {
      try {
        const arr = JSON.parse(rawJson);
        if (Array.isArray(arr)) return arr.map(String);
      } catch {}
    }
    const txt = String((valueInput && valueInput.value) || "");
    return txt.split(",").map(s => s.trim()).filter(Boolean);
  }

  function setOperatorOptions(opSelect, type) {
    if (!opSelect) return;

    let current = String(opSelect.value || "=");
    if (current === "!=") current = "<>";
    opSelect.innerHTML = "";

    const opts = cmpOptionsFor(type);
    for (const o of opts) {
      const opt = document.createElement("option");
      opt.value = o.value;
      opt.textContent = o.label;
      opSelect.appendChild(opt);
    }

    // Keep current if still valid; else default to "="
    const allowed = new Set(opts.map(o => o.value));
    opSelect.value = allowed.has(current) ? current : "=";
  }

  function setValueDisplay(valueInput, op, values) {
    if (!valueInput) return;
    if (!operatorNeedsValue(op)) {
      valueInput.value = "(none)";
      if (valueInput.dataset) delete valueInput.dataset.values;
      return;
    }
    const arr = Array.isArray(values) ? values : [];
    valueInput.value = operatorIsSingleValue(op)
      ? (arr[0] || "")
      : arr.join(", ");
    if (valueInput.dataset) valueInput.dataset.values = JSON.stringify(arr);
  }

  function attachValuePickerToRow(row) {
    if (!row) return;

    const colInput = row.querySelector(".column-input");
    const typeInput = row.querySelector(".type-input");
    const opSelect = row.querySelector(".operator-select");
    const valueInput = row.querySelector(".value-input");

    if (!colInput || !opSelect || !valueInput) return;

    // Ensure operator options match the column type (when type known)
    const sync = () => {
      const col = String(colInput.value || "").trim();
      const inferredType = getColType(col);
      const type = inferredType || (typeInput ? String(typeInput.value || "") : "");
      if (typeInput && type) typeInput.value = type;
      setOperatorOptions(opSelect, type);

      const op = String(opSelect.value || "=");
      if (!operatorNeedsValue(op)) {
        setValueDisplay(valueInput, op, []);
      }
    };

    // Make value open the modal
    valueInput.readOnly = true;
    valueInput.placeholder = "Click to select value(s)";

    const open = () => {
      const col = String(colInput.value || "").trim();
      if (!col) {
        // Redirect to column picker modal
        setTimeout(() => openVariablePickerForTableInput(colInput), 0);
        return;
      }

      const type = getColType(col) || (typeInput ? String(typeInput.value || "") : "");
      const opRaw = String(opSelect.value || "=");
      const op = (opRaw === "!=") ? "<>" : opRaw;

      if (!operatorNeedsValue(op)) return;

      const pre = parseValuesFromInput(valueInput);

      const allowMulti = (op === "=" || op === "<>");
      const allowCustom = isNumericOp(op) || isTextOp(op);

      window.ValuePickerService.open({
        column: unwrapBrackets(col),
        type,
        operator: op,
        allowMulti,
        allowCustom,
        selectedValues: pre,
        onSelect: (values) => {
          const arr = Array.isArray(values) ? values.map(String) : [];
          const final = operatorIsSingleValue(op) ? (arr.length ? [arr[0]] : []) : arr;
          setValueDisplay(valueInput, op, final);
        }
      }).catch(err => alert(err.message || String(err)));
    };

    // Prevent duplicate bindings
    if (!valueInput.dataset.vpBound) {
      valueInput.dataset.vpBound = "1";
      valueInput.addEventListener("focus", (e) => { e.preventDefault(); open(); });
      valueInput.addEventListener("click", () => valueInput.focus());
    }

    if (!colInput.dataset.vpBound) {
      colInput.dataset.vpBound = "1";
      colInput.addEventListener("input", () => {
        // Clear values on column change
        valueInput.value = "";
        if (valueInput.dataset) delete valueInput.dataset.values;
        sync();
      });
      colInput.addEventListener("change", sync);
      colInput.addEventListener("blur", sync);
    }

    if (!opSelect.dataset.vpBound) {
      opSelect.dataset.vpBound = "1";
      opSelect.addEventListener("change", () => {
        const op = String(opSelect.value || "=");
        if (!operatorNeedsValue(op)) setValueDisplay(valueInput, op, []);
        else {
          // When moving to a single-value op, keep only first selected value
          const cur = parseValuesFromInput(valueInput);
          if (operatorIsSingleValue(op) && cur.length > 1) setValueDisplay(valueInput, op, [cur[0]]);
        }
      });
    }

    // Initial sync
    sync();
  }

  // Patch addFilterRow so new rows get the picker
  const originalAddFilterRow = (typeof window.addFilterRow === "function") ? window.addFilterRow : null;
  if (originalAddFilterRow) {
    window.addFilterRow = function (...args) {
      const before = document.querySelectorAll("#filterTableBody tr").length;
      const res = originalAddFilterRow.apply(this, args);
      const after = document.querySelectorAll("#filterTableBody tr");
      if (after.length > before) attachValuePickerToRow(after[after.length - 1]);
      return res;
    };
  }

  const filterModalEl = document.getElementById("filterModal");
  if (filterModalEl) {
    filterModalEl.addEventListener("shown.bs.modal", () => {
      document.querySelectorAll("#filterTableBody tr").forEach(attachValuePickerToRow);
    });
  }

  // Emit a richer filterLogic in TABLE mode on save, without breaking existing 'filters' usage in script.js.
  const saveBtn = document.querySelector(".save-filter-btn");
  if (saveBtn) {
    saveBtn.addEventListener("click", () => {
      const blocksPane = document.getElementById("filtersBlocksPane");
      const blocksActive = blocksPane && blocksPane.classList.contains("active");
      if (blocksActive) return;
        

      const rows = document.querySelectorAll("#filterTableBody tr");
      const conditions = [];

      rows.forEach(row => {
        const col = row.querySelector(".column-input") && row.querySelector(".column-input").value ? row.querySelector(".column-input").value.trim() : "";
        const op = row.querySelector(".operator-select") ? row.querySelector(".operator-select").value : "=";
        const vInput = row.querySelector(".value-input");
        const values = parseValuesFromInput(vInput);

        if (!col) return;

        conditions.push({
          column: `[[${unwrapBrackets(col)}]]`,
          op: String(op || "="),
          values: operatorNeedsValue(op) ? values : []
        });
      });

      window.filterLogic = { mode: "table", conditions };
    }, true);
  }

})();
