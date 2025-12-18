/* filters-utils.compat.global.js
 *
 * Shared helpers for the Filters module (table mode + Blockly mode).
 * Exposed as `window.FilterUtils` to avoid code duplication without ESM/bundler.
 */
/* global allTablesPropsWithTypes */

(function () {
  "use strict";

  function unwrapBrackets(s) {
    const t = String(s || "").trim();
    return t.replace(/^\[\[/, "").replace(/\]\]$/, "");
  }

  function resolveTypesDict() {
    try {
      if (typeof allTablesPropsWithTypes !== "undefined" && allTablesPropsWithTypes) return allTablesPropsWithTypes;
    } catch {
      // ignore
    }
    return window.allTablesPropsWithTypes || null;
  }

  function getColType(rawTableDotCol) {
    const raw = unwrapBrackets(rawTableDotCol);
    const dict = resolveTypesDict();
    if (dict && Object.prototype.hasOwnProperty.call(dict, raw)) return String(dict[raw] || "");
    return "";
  }

  function isIntegerType(t) {
    const x = String(t || "").toLowerCase();
    return x.includes("int") || x.includes("long") || x.includes("bigint") || x.includes("smallint");
  }

  function operatorNeedsValue(op) {
    return !(op === "IS NULL" || op === "IS NOT NULL");
  }

  function operatorIsSingleValue(op) {
    return (op === ">=" || op === ">" || op === "<" || op === "<=" || op === "STARTS_WITH" || op === "ENDS_WITH");
  }

  function isNumericOp(op) {
    return op === ">=" || op === ">" || op === "<" || op === "<=";
  }

  function isTextOp(op) {
    return op === "STARTS_WITH" || op === "ENDS_WITH";
  }

  function cmpOptionsFor(type, cfg) {
    const config = cfg && typeof cfg === "object" ? cfg : {};
    const t = String(type || "");
    const isInt = isIntegerType(t);

    const notEqualValue = (config.notEqualValue !== undefined) ? String(config.notEqualValue) : "!=";
    const notEqualLabel = (config.notEqualLabel !== undefined) ? String(config.notEqualLabel) : "!=";
    const startsWithLabel = (config.startsWithLabel !== undefined) ? String(config.startsWithLabel) : "Début de texte";
    const endsWithLabel = (config.endsWithLabel !== undefined) ? String(config.endsWithLabel) : "Fin de texte";

    const opts = [
      { label: "=", value: "=" },
      { label: notEqualLabel, value: notEqualValue }
    ];

    if (isInt) {
      opts.push(
        { label: ">=", value: ">=" },
        { label: ">", value: ">" },
        { label: "<", value: "<" },
        { label: "<=", value: "<=" }
      );
    } else {
      opts.push(
        { label: startsWithLabel, value: "STARTS_WITH" },
        { label: endsWithLabel, value: "ENDS_WITH" }
      );
    }

    opts.push(
      { label: "IS NULL", value: "IS NULL" },
      { label: "IS NOT NULL", value: "IS NOT NULL" }
    );

    return opts;
  }

  window.FilterUtils = Object.assign(window.FilterUtils || {}, {
    unwrapBrackets,
    getColType,
    isIntegerType,
    operatorNeedsValue,
    operatorIsSingleValue,
    isNumericOp,
    isTextOp,
    cmpOptionsFor
  });
})();

