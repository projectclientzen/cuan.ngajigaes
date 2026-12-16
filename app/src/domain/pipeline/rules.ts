import type { ConditionConfig } from "./config";
import type { Facts, Rule, Tri } from "./types";

/** Evaluasi satu aturan terstruktur. Fakta yang belum pasti menghasilkan "unknown", bukan false. */
export function evalRule(rule: Rule, facts: Facts): Tri {
  const arg = rule.field === "contact.owns_product" || rule.field === "contact.has_tag" ? String(rule.value ?? "") : undefined;
  const fact = facts.get(rule.field, arg);
  if (fact.state === "unknown") return "unknown";
  const v = fact.value;

  switch (rule.op) {
    case "is_true":
      return v === true ? "true" : "false";
    case "is_false":
      return v === false ? "true" : "false";
    case "eq":
      return v === rule.value ? "true" : "false";
    case "neq":
      return v !== rule.value ? "true" : "false";
    case "in":
      return Array.isArray(rule.value) && rule.value.includes(String(v)) ? "true" : "false";
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      if (typeof v !== "number" || typeof rule.value !== "number") return "unknown";
      const ok = rule.op === "gt" ? v > rule.value : rule.op === "gte" ? v >= rule.value : rule.op === "lt" ? v < rule.value : v <= rule.value;
      return ok ? "true" : "false";
    }
  }
}

/** Logika tiga nilai (Kleene): DAN false bila ada false; ATAU true bila ada true; selain itu unknown bila ada unknown. */
export function evalCondition(cfg: Pick<ConditionConfig, "match" | "rules">, facts: Facts): Tri {
  const results = cfg.rules.map((r) => evalRule(r as Rule, facts));
  if (cfg.match === "all") {
    if (results.includes("false")) return "false";
    return results.includes("unknown") ? "unknown" : "true";
  }
  if (results.includes("true")) return "true";
  return results.includes("unknown") ? "unknown" : "false";
}
