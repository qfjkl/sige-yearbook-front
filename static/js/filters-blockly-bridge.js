/* filters-blockly-bridge.compat.v5.js
 *
 * Upgrade of your current blocks implementation WITHOUT breaking your existing HTML/toolbox ids.
 *
 * Adds comparison operators in blocks mode:
 *   =, !=, >=, >, <, <=, IS NULL, IS NOT NULL, STARTS_WITH, ENDS_WITH
 *
 * Rules:
 * - >=,>,<,<= only for integer-like types: int/long/bigint/smallint (detected by substring).
 * - IS NULL / IS NOT NULL require no values.
 * - STARTS_WITH / ENDS_WITH are single-value text operators (mapped to LIKE in compilation).
 * - Clicking VALUE with no column redirects to the variable picker modal (autocomplete).
 * - Value picker allows manual values for numeric and text operators, and supports single vs multi selection.
 *
 * Depends on:
 * - script.js (autocompleteModal, showSuggestions, currentInput, etc.)
 * - filters-ui-enhancements.compat.v4.js (ValuePickerService)
 */

(function () {
  "use strict";

  const FilterUtils = window.FilterUtils;
  if (!FilterUtils) {
    console.error("FilterUtils not found. Ensure filters-utils.js is loaded before filters-blockly-bridge.js");
    return;
  }

  function $(sel) { return document.querySelector(sel); }
  function isVisible(el) { return !!(el && el.offsetParent !== null); }

  const TERM = "TERM";
  const OP = "OP";

  let workspace = null;

  // ------------------------------------------------------------
  // Autocomplete Modal bridge (script.js)
  // ------------------------------------------------------------
  function ensureScriptAutocompleteAPIs() {
    if (typeof autocompleteModal === "undefined") throw new Error("autocompleteModal not found. Ensure script.js is loaded.");
    if (typeof autocompleteModalInput === "undefined") throw new Error("autocompleteModalInput not found. Ensure script.js is loaded.");
    if (typeof showSuggestions !== "function") throw new Error("showSuggestions() not found. Ensure script.js is loaded.");
    if (typeof unwrapIfTagged !== "function") {
      window.unwrapIfTagged = function (s) { return String(s || "").replace(/^\[\[/, "").replace(/\]\]$/, ""); };
    }
  }

  function makeProxyCurrentInput(setValueCb, getValueCb) {
    const proxy = {};
    Object.defineProperty(proxy, "value", {
      get: () => String(getValueCb()),
      set: (v) => { setValueCb(String(v)); }
    });
    proxy.dispatchEvent = function () {};
    return proxy;
  }

  function openVariablePickerForField(field) {
    try {
      ensureScriptAutocompleteAPIs();

      // currentInput is defined in script.js (top-level let)
      // eslint-disable-next-line no-undef
      currentInput = makeProxyCurrentInput(
        (v) => field.setValue(String(v)),
        () => field.getValue()
      );

      const current = String(field.getValue() || "");
      // eslint-disable-next-line no-undef
      autocompleteModalInput.value = unwrapIfTagged(current).trim().replace(/^\[+|\]+$/g, "");
      // eslint-disable-next-line no-undef
      showSuggestions(autocompleteModalInput.value);
      // eslint-disable-next-line no-undef
      autocompleteModal.show();
    } catch (err) {
      console.error(err);
    }
  }

  // ------------------------------------------------------------
  // Types & operator logic
  // ------------------------------------------------------------
  function unwrapBrackets(s) {
    return FilterUtils.unwrapBrackets(s);
  }

  function getColType(rawTableDotCol) {
    return FilterUtils.getColType(rawTableDotCol);
  }

  function isIntegerType(t) {
    return FilterUtils.isIntegerType(t);
  }

  function operatorNeedsValue(op) {
    return FilterUtils.operatorNeedsValue(op);
  }

  function operatorIsSingleValue(op) {
    return FilterUtils.operatorIsSingleValue(op);
  }

  function isNumericOp(op) {
    return FilterUtils.isNumericOp(op);
  }

  function isTextOp(op) {
    return FilterUtils.isTextOp(op);
  }

  function cmpOptionsFor(type) {
    return FilterUtils.cmpOptionsFor(type).map(o => [o.label, o.value]);
  }

  // ------------------------------------------------------------
  // Block data helpers
  // ------------------------------------------------------------
  function parseBlockData(block) {
    try {
      const d = block.data ? JSON.parse(block.data) : {};
      return (d && typeof d === "object") ? d : {};
    } catch {
      return {};
    }
  }

  function writeBlockData(block, patch) {
    const cur = parseBlockData(block);
    const next = Object.assign({}, cur, patch);
    block.data = JSON.stringify(next);
    return next;
  }

  function updateValueDisplay(block, field) {
    const op = String(block.getFieldValue("CMP") || "=");
    const data = parseBlockData(block);
    const values = Array.isArray(data.values) ? data.values : [];

    if (!operatorNeedsValue(op)) {
      field.setValue("(none)");
      return;
    }

    if (values.length === 0) field.setValue("Select value(s)");
    else if (operatorIsSingleValue(op)) field.setValue(String(values[0]));
    else if (values.length === 1) field.setValue(String(values[0]));
    else field.setValue(`${values.length} values`);
  }

  function clearValues(block) {
    writeBlockData(block, { values: [], manual: false });
    const f = block.getField("VAL");
    if (f) updateValueDisplay(block, f);
  }

  // ------------------------------------------------------------
  // Value picker integration
  // ------------------------------------------------------------
  function openValuePickerForBlock(block, displayField) {
    if (!window.ValuePickerService || typeof window.ValuePickerService.open !== "function") {
      setTimeout(() => alert("Value Picker is not available. Ensure filters-ui-enhancements.compat.v4.js is loaded."), 0);
      return;
    }

    const col = String(block.getFieldValue("COL") || "").trim();
    if (!col) {
      const colField = block.getField && block.getField("COL");
      if (colField) setTimeout(() => openVariablePickerForField(colField), 0);
      else setTimeout(() => alert("Select a variable first."), 0);
      return;
    }

    const type = String(block.getFieldValue("TYPE") || getColType(col) || "");
    const op = String(block.getFieldValue("CMP") || "=");

    if (!operatorNeedsValue(op)) return;

    // Enforce allowed operators for type (extra safety)
    if ((op === ">=" || op === ">" || op === "<" || op === "<=") && !isIntegerType(type)) {
      setTimeout(() => alert("This operator is only available for integer columns."), 0);
      block.setFieldValue("=", "CMP");
      return;
    }

    const data = parseBlockData(block);
    const preselected = Array.isArray(data.values) ? data.values : [];

    const allowMulti = !operatorIsSingleValue(op) && (op === "=" || op === "!=");
    const allowCustom = isNumericOp(op) || isTextOp(op);

    window.ValuePickerService.open({
      column: unwrapBrackets(col),
      type,
      operator: op,
      allowMulti,
      allowCustom,
      selectedValues: preselected,
      onSelect: (values, meta) => {
        const arr = Array.isArray(values) ? values.map(String) : [];
        const finalValues = operatorIsSingleValue(op) ? (arr.length ? [arr[0]] : []) : arr;
        writeBlockData(block, { values: finalValues, manual: !!(meta && meta.manual) });
        updateValueDisplay(block, displayField);
      }
    }).catch(err => alert(err.message || String(err)));
  }

  // ------------------------------------------------------------
  // Blockly theme + blocks
  // ------------------------------------------------------------
  function buildTheme() {
    const Blockly = window.Blockly;
    const baseTheme = (Blockly.Themes && Blockly.Themes.Zelos) ? Blockly.Themes.Zelos : Blockly.Themes.Classic;

    return Blockly.Theme.defineTheme("yearbook_filters_theme", {
      base: baseTheme,
      fontStyle: { family: "system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif", weight: "600", size: 11 },
      componentStyles: {
        workspaceBackgroundColour: "#F8FAFC",
        toolboxBackgroundColour: "#FFFFFF",
        toolboxForegroundColour: "#14532D",
        flyoutBackgroundColour: "#ECFDF5",
        flyoutForegroundColour: "#14532D",
        flyoutOpacity: 1,
        scrollbarColour: "#BBF7D0",
        scrollbarOpacity: 0.9,
        insertionMarkerColour: "#14532D",
        insertionMarkerOpacity: 0.25
      },
      blockStyles: {
        where_style: { colourPrimary: "#14532D", colourSecondary: "#166534", colourTertiary: "#052E16" },
        condition_style: { colourPrimary: "#2563EB", colourSecondary: "#1D4ED8", colourTertiary: "#1E40AF" },
        group_style: { colourPrimary: "#7C3AED", colourSecondary: "#6D28D9", colourTertiary: "#5B21B6" },
        and_style: { colourPrimary: "#16A34A", colourSecondary: "#15803D", colourTertiary: "#166534" },
        or_style: { colourPrimary: "#F59E0B", colourSecondary: "#D97706", colourTertiary: "#B45309" },
        not_style: { colourPrimary: "#EF4444", colourSecondary: "#DC2626", colourTertiary: "#B91C1C" }
      }
    });
  }

  function defineBlocks() {
    const Blockly = window.Blockly;
    if (Blockly.Blocks.where_root) return;

    Blockly.Blocks.where_root = {
      init: function () {
        this.appendStatementInput("BODY").setCheck(TERM).appendField("WHERE");
        this.setStyle("where_style");
      }
    };

    Blockly.Blocks.term_group = {
      init: function () {
        this.appendStatementInput("BODY").setCheck(TERM).appendField("GROUP (");
        this.appendDummyInput().appendField(")");
        this.setPreviousStatement(true, TERM);
        this.setNextStatement(true, OP);
        this.setStyle("group_style");
      }
    };

    Blockly.Blocks.term_not = {
      init: function () {
        this.appendStatementInput("BODY").setCheck(TERM).appendField("NOT");
        this.setPreviousStatement(true, TERM);
        this.setNextStatement(true, OP);
        this.setStyle("not_style");
      }
    };

    Blockly.Blocks.term_condition = {
      init: function () {
        const Blockly = window.Blockly;

        const colField = new Blockly.FieldTextInput("");
        // Gesture-safe: open modal after click completes
        colField.showEditor_ = () => setTimeout(() => openVariablePickerForField(colField), 0);

        const cmpField = new Blockly.FieldDropdown(() => {
          const col = String(this.getFieldValue("COL") || "").trim();
          const type = getColType(col);
          return cmpOptionsFor(type);
        });

        // Value field
        const valueField = new Blockly.FieldTextInput("Select value(s)");
        valueField.showEditor_ = () => {
          const col = String(this.getFieldValue("COL") || "").trim();
          if (!col) {
            const colF = this.getField("COL");
            if (colF) setTimeout(() => openVariablePickerForField(colF), 0);
            return;
          }

          const op = String(this.getFieldValue("CMP") || "=");
          if (!operatorNeedsValue(op)) return;

          setTimeout(() => openValuePickerForBlock(this, valueField), 0);
        };

        this.appendDummyInput()
          .appendField("CONDITION")
          .appendField(colField, "COL")
          .appendField(cmpField, "CMP")
          .appendField("value")
          .appendField(valueField, "VAL");

        this.appendDummyInput()
          .appendField("type")
          .appendField((Blockly.FieldLabelSerializable ? new Blockly.FieldLabelSerializable("") : new Blockly.FieldLabel("")), "TYPE");

        this.setPreviousStatement(true, TERM);
        this.setNextStatement(true, OP);
        this.setStyle("condition_style");
        this.data = JSON.stringify({ values: [], manual: false });

        this.setOnChange((ev) => {
          if (!ev || (ev.type !== Blockly.Events.BLOCK_CHANGE && ev.type !== Blockly.Events.BLOCK_MOVE)) return;

          // Only react to events that target THIS block
          if (ev.blockId && ev.blockId !== this.id) return;

          const col = String(this.getFieldValue("COL") || "").trim();
          const raw = unwrapBrackets(col);
          const type = getColType(raw);
          const typeField = this.getField("TYPE");
          if (typeField) typeField.setValue(type ? String(type) : "");

          if (ev.type === Blockly.Events.BLOCK_CHANGE && ev.name === "COL") {
            // Reset values on column change
            clearValues(this);

            // Ensure current operator is valid for this type; if not, reset to '='
            const allowed = cmpOptionsFor(type).map(o => o[1]);
            const currentOp = String(this.getFieldValue("CMP") || "=");
            if (!allowed.includes(currentOp)) this.setFieldValue("=", "CMP");
            updateValueDisplay(this, this.getField("VAL"));
          }

          if (ev.type === Blockly.Events.BLOCK_CHANGE && ev.name === "CMP") {
            const op = String(this.getFieldValue("CMP") || "=");
            const d = parseBlockData(this);
            const values = Array.isArray(d.values) ? d.values : [];

            if (!operatorNeedsValue(op)) {
              writeBlockData(this, { values: [], manual: false });
            } else if (operatorIsSingleValue(op) && values.length > 1) {
              writeBlockData(this, { values: [String(values[0])], manual: !!d.manual });
            }

            // Numeric ops must be integer type
            if ((op === ">=" || op === ">" || op === "<" || op === "<=") && !isIntegerType(type)) {
              this.setFieldValue("=", "CMP");
              writeBlockData(this, { values: [], manual: false });
            }

            updateValueDisplay(this, this.getField("VAL"));
          }
        });

        updateValueDisplay(this, this.getField("VAL"));
      }
    };

    Blockly.Blocks.op_and = {
      init: function () {
        this.appendDummyInput().appendField("AND");
        this.setPreviousStatement(true, OP);
        this.setNextStatement(true, TERM);
        this.setStyle("and_style");
      }
    };

    Blockly.Blocks.op_or = {
      init: function () {
        this.appendDummyInput().appendField("OR");
        this.setPreviousStatement(true, OP);
        this.setNextStatement(true, TERM);
        this.setStyle("or_style");
      }
    };
  }

  function ensureWorkspace() {
    if (workspace) return workspace;

    const Blockly = window.Blockly;
    const div = $("#filterBlocklyDiv");
    const toolbox = $("#filterBlocklyToolbox");

    if (!div || !toolbox) return null;

    const theme = buildTheme();
    defineBlocks();

    workspace = Blockly.inject(div, {
      toolbox: toolbox,
      trashcan: true,
      scrollbars: true,
      renderer: "zelos",
      theme: theme,
      zoom: { controls: true, wheel: true, startScale: 0.78, maxScale: 1.6, minScale: 0.35, scaleSpeed: 1.15 }
    });

    const w = workspace.newBlock("where_root");
    w.initSvg(); w.render();
    w.moveBy(30, 30);

    return workspace;
  }

  // ------------------------------------------------------------
  // Parse workspace -> AST
  // ------------------------------------------------------------
  function workspaceToAst() {
    if (!workspace) throw new Error("Workspace not initialized.");
    const tops = workspace.getTopBlocks(true);
    const where = tops.find(b => b.type === "where_root");
    if (!where) throw new Error("WHERE block is missing.");
    const bodyFirst = where.getInputTargetBlock("BODY");
    if (!bodyFirst) throw new Error("WHERE must start with a TERM (CONDITION, GROUP, NOT).");
    return exprFromFirstTerm(bodyFirst);
  }

  function exprFromFirstTerm(firstTermBlock) {
    if (!isTerm(firstTermBlock)) throw new Error("Expression must start with a TERM.");
    const terms = [termFromBlock(firstTermBlock)];
    let op = null;

    let opBlock = firstTermBlock.getNextBlock();
    while (opBlock) {
      if (opBlock.type !== "op_and" && opBlock.type !== "op_or") throw new Error("After a TERM, only AND/OR are allowed.");
      const thisOp = (opBlock.type === "op_and") ? "AND" : "OR";
      if (!op) op = thisOp;
      if (op && thisOp !== op) throw new Error("Mixing AND and OR at the same level is not allowed. Use GROUP blocks to define precedence.");

      const nextTermBlock = opBlock.getNextBlock();
      if (!nextTermBlock) throw new Error("AND/OR must be followed by a TERM.");
      if (!isTerm(nextTermBlock)) throw new Error("After AND/OR, only a TERM is allowed.");

      terms.push(termFromBlock(nextTermBlock));
      opBlock = nextTermBlock.getNextBlock();
    }

    return { kind: "chain", op: op || "AND", terms };
  }

  function isTerm(block) {
    return block && (block.type === "term_condition" || block.type === "term_group" || block.type === "term_not");
  }

  function termFromBlock(block) {
    if (block.type === "term_condition") {
      const col = String(block.getFieldValue("COL") || "").trim();
      const raw = unwrapBrackets(col);
      const type = getColType(raw);
      const cmp = String(block.getFieldValue("CMP") || "=");
      const data = parseBlockData(block);
      const values = Array.isArray(data.values) ? data.values.map(String) : [];

      return {
        kind: "condition",
        column: col.startsWith("[[") ? col : `[[${raw}]]`,
        rawColumn: raw,
        type: String(type || ""),
        cmp,
        values
      };
    }

    if (block.type === "term_group") {
      const bodyFirst = block.getInputTargetBlock("BODY");
      if (!bodyFirst) throw new Error("GROUP requires a BODY starting with a TERM.");
      return { kind: "group", expr: exprFromFirstTerm(bodyFirst) };
    }

    if (block.type === "term_not") {
      const inner = block.getInputTargetBlock("BODY");
      if (!inner) throw new Error("NOT requires a TERM inside.");
      if (inner.getNextBlock()) throw new Error("NOT can wrap only a single TERM. Use GROUP to negate a full expression.");
      return { kind: "not", term: termFromBlock(inner) };
    }

    throw new Error("Unsupported TERM block.");
  }

  // ------------------------------------------------------------
  // Compile AST -> SQL
  // ------------------------------------------------------------
  function compileExprToSql(expr) {
    const op = String(expr.op || "AND").toUpperCase();
    const terms = Array.isArray(expr.terms) ? expr.terms : [];
    if (!terms.length) return { sql: "(1=1)", params: [] };

    const compiled = terms.map(t => compileTermToSql(t));
    const sql = compiled.map(x => x.sql).join(` ${op} `);
    const params = compiled.flatMap(x => x.params);
    return { sql: `(${sql})`, params };
  }

  function compileTermToSql(term) {
    if (term.kind === "condition") return compileConditionToSql(term);
    if (term.kind === "group") {
      const inner = compileExprToSql(term.expr);
      return { sql: `(${inner.sql})`, params: inner.params };
    }
    if (term.kind === "not") {
      const inner = compileTermToSql(term.term);
      return { sql: `(NOT (${inner.sql}))`, params: inner.params };
    }
    throw new Error("Unknown term.");
  }

  function compileConditionToSql(c) {
    const col = String(c.column || "").trim();
    const values = Array.isArray(c.values) ? c.values : [];
    const cmp = String(c.cmp || "=");
    const type = String(c.type || "");

    if (!col) throw new Error("CONDITION: empty column.");

    if (cmp === "IS NULL") return { sql: `${col} IS NULL`, params: [] };
    if (cmp === "IS NOT NULL") return { sql: `${col} IS NOT NULL`, params: [] };

    // START/END text -> LIKE
    if (cmp === "STARTS_WITH" || cmp === "ENDS_WITH") {
      if (values.length === 0) throw new Error(`CONDITION: no value for ${col}.`);
      const v = String(values[0]);
      const pattern = (cmp === "STARTS_WITH") ? `${v}%` : `%${v}`;
      return { sql: `${col} LIKE ?`, params: [pattern] };
    }

    // Numeric comparisons
    if (cmp === ">=" || cmp === ">" || cmp === "<" || cmp === "<=") {
      if (!isIntegerType(type)) throw new Error(`CONDITION: numeric operator not allowed for ${col}.`);
      if (values.length === 0) throw new Error(`CONDITION: no value for ${col}.`);
      const v = String(values[0]).trim();
      if (!/^[-+]?\d+$/.test(v)) throw new Error(`CONDITION: invalid integer for ${col}.`);
      return { sql: `${col} ${cmp} ?`, params: [v] };
    }

    // Equality / inequality with IN inference
    if (cmp === "=" || cmp === "!=") {
      if (values.length === 0) throw new Error(`CONDITION: no value(s) for ${col}.`);
      const isNot = (cmp === "!=");

      if (values.length === 1) {
        return { sql: `${col} ${isNot ? "<>" : "="} ?`, params: [String(values[0])] };
      }

      const placeholders = values.map(() => "?").join(", ");
      return { sql: `${col} ${isNot ? "NOT IN" : "IN"} (${placeholders})`, params: values.map(String) };
    }

    throw new Error(`CONDITION: unsupported operator '${cmp}'.`);
  }

  function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function validateWorkspaceConditions() {
    if (!workspace) return { ok: true, issues: [] };
    const issues = [];
    const blocks = workspace.getAllBlocks(false).filter(b => b.type === "term_condition");

    for (const b of blocks) {
      const col = String(b.getFieldValue("COL") || "").trim();
      const cmp = String(b.getFieldValue("CMP") || "=");
      const type = String(b.getFieldValue("TYPE") || getColType(col) || "");
      const data = parseBlockData(b);
      const values = Array.isArray(data.values) ? data.values : [];

      if (!col) {
        issues.push({ block: b, msg: "Condition without variable." });
        continue;
      }

      if (!operatorNeedsValue(cmp)) continue;

      if (values.length === 0) {
        issues.push({ block: b, msg: `No value(s) for ${col}.` });
        continue;
      }

      if (operatorIsSingleValue(cmp) && values.length > 1) {
        issues.push({ block: b, msg: `Operator ${cmp} requires a single value (${col}).` });
        continue;
      }

      if ((cmp === ">=" || cmp === ">" || cmp === "<" || cmp === "<=") && !isIntegerType(type)) {
        issues.push({ block: b, msg: `Operator ${cmp} not allowed for non-integer column ${col}.` });
        continue;
      }
    }

    if (issues.length > 0) {
      try { issues[0].block.select(); } catch {}
    }

    return { ok: issues.length === 0, issues };
  }

  function exportWorkspaceXml() {
    ensureWorkspace();
    if (!workspace) return "<xml></xml>";
    const dom = window.Blockly.Xml.workspaceToDom(workspace);
    return window.Blockly.Xml.domToText(dom);
  }

  function astToFilterLogicExpr(ast) {
    function parseTableCol(rawColumn) {
      const raw = unwrapBrackets(rawColumn);
      const idx = raw.indexOf(".");
      if (idx < 1 || idx === raw.length - 1) return { table: "", column: "" };
      return { table: raw.slice(0, idx), column: raw.slice(idx + 1) };
    }

    function term(t) {
      if (!t || typeof t !== "object") throw new Error("Invalid term.");
      if (t.kind === "condition") {
        const { table, column } = parseTableCol(t.rawColumn || t.column || "");
        return {
          kind: "condition",
          table,
          column,
          type: String(t.type || ""),
          cmp: String(t.cmp || "="),
          values: Array.isArray(t.values) ? t.values.map(String) : []
        };
      }
      if (t.kind === "group") return { kind: "group", expr: expr(t.expr) };
      if (t.kind === "not") return { kind: "not", term: term(t.term) };
      throw new Error("Invalid term kind.");
    }

    function expr(e) {
      if (!e || typeof e !== "object") throw new Error("Invalid expression.");
      if (e.kind !== "chain") throw new Error("Invalid expression kind.");
      const op = String(e.op || "AND").toUpperCase();
      if (op !== "AND" && op !== "OR") throw new Error("Invalid chain operator.");
      const terms = Array.isArray(e.terms) ? e.terms.map(term) : [];
      if (!terms.length) throw new Error("Empty expression.");
      return { kind: "chain", op, terms };
    }

    return expr(ast);
  }

  function compileAndPreview() {
    if (!workspace) return;

    window.filterLogic = { mode: "blocks", ok: false, ast: null, sql: null, params: null };
    window.filter_logic = { version: 1, workspaceXml: exportWorkspaceXml(), expr: null, ok: false, issues: [] };

    const v = validateWorkspaceConditions();
    if (!v.ok) {
      const lines = v.issues.map((x, i) => `${i + 1}) ${x.msg}`);
      window.filterLogic = { mode: "blocks", ok: false, issues: lines, ast: null, sql: null, params: null };
      window.filter_logic = { version: 1, workspaceXml: exportWorkspaceXml(), expr: null, ok: false, issues: lines };
      alert(`Fix these issues before compiling:\n\n${lines.join("\n")}`);
      return { ast: null, compiled: null };
    }

    let ast = null;
    try {
      ast = workspaceToAst();
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      window.filterLogic = { mode: "blocks", ok: false, issues: [msg], ast: null, sql: null, params: null };
      window.filter_logic = { version: 1, workspaceXml: exportWorkspaceXml(), expr: null, ok: false, issues: [msg] };
      alert(msg);
      return { ast: null, compiled: null };
    }

    const compiled = compileExprToSql(ast);

    setText("filterBlocksSql", "WHERE " + compiled.sql);
    setText("filterBlocksAst", JSON.stringify({ ast, params: compiled.params }, null, 2));
    window.filterLogic = { mode: "blocks", ok: true, ast, sql: compiled.sql, params: compiled.params };
    window.filter_logic = {
      version: 1,
      workspaceXml: exportWorkspaceXml(),
      expr: astToFilterLogicExpr(ast),
      ok: true,
      issues: []
    };

    return { ast, compiled };
  }

  // ------------------------------------------------------------
  // UI Wiring
  // ------------------------------------------------------------
  function wire() {
    const filterModalEl = document.getElementById("filterModal");
    if (!filterModalEl) return;

    filterModalEl.addEventListener("shown.bs.modal", function () {
      if (isVisible($("#filterBlocklyDiv"))) {
        ensureWorkspace();
        if (workspace) window.Blockly.svgResize(workspace);
      }
    });

    document.addEventListener("shown.bs.tab", function (e) {
      const target = e.target;
      if (!target) return;
      if (target.id === "filters-blocks-tab" || target.getAttribute("data-bs-target") === "#filtersBlocksPane") {
        ensureWorkspace();
        if (workspace) window.Blockly.svgResize(workspace);
      }
    });

    document.addEventListener("click", function (e) {
      const btn = e.target.closest ? e.target.closest("button") : null;
      if (!btn) return;

      try {
        if (btn.id === "btnBlocksCompile") {
          ensureWorkspace();
          compileAndPreview();
        }
      } catch (err) {
        console.error(err);
        alert(err.message || String(err));
      }
    });

    const saveBtn = document.querySelector(".save-filter-btn");
    if (saveBtn) {
      saveBtn.addEventListener("click", function () {
        const blocksPane = document.getElementById("filtersBlocksPane");
        const blocksActive = blocksPane && blocksPane.classList.contains("active");
        if (!blocksActive) return;

        try {
          ensureWorkspace();
          compileAndPreview();
        } catch (err) {
          console.error(err);
          alert(err.message || String(err));
        }
      }, true);
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();

})();
