import { PLUGIN_CONTRACT_VERSION } from "../contracts/plugins";
import { SCHEMA_KEYWORDS } from "../plugins/schema";

export function renderCustomRuleSchemaHelp(): string {
  const keywordsByType = Object.entries(SCHEMA_KEYWORDS)
    .map(([type, keywords]) => `  ${type}: ${keywords.length === 0 ? "none" : keywords.join(", ")}`)
    .join("\n");

  return `Custom rule schema

Default-export an object from a self-contained TypeScript file.

Required:
  contractVersion: ${PLUGIN_CONTRACT_VERSION}
  metadata.name: a non-empty string
  settingsSchema: a descriptor for the rule's settings object
  evaluate(context): runs in the browser and returns
    { elementsInspected, violations } for one check case

Optional:
  metadata.description: a string
  finalize(observations): returns the outcome for the rule across check cases

settingsSchema:
  Every descriptor needs a type. Additional keywords by type:
${keywordsByType}

  exactKeys requires every listed field and rejects unlisted fields.
  Define a schema in properties for each listed field.
  Use exactKeys: [] to require an empty settings object.

Example:
  export default {
    contractVersion: ${PLUGIN_CONTRACT_VERSION},
    metadata: { name: "count-landmarks" },
    settingsSchema: { type: "object", exactKeys: [] },
    evaluate: async () => ({
      elementsInspected: document.querySelectorAll("main").length,
      violations: [],
    }),
  };
`;
}
