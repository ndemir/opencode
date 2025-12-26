import z from "zod"
import { Tool } from "./tool"
import { ACE, Playbook } from "../ace"

export const PlaybookTool = Tool.define("playbook", async () => {
  return {
    description:
      "Manage the ACE Playbook - view, add, or remove learned patterns. Use 'list' to see all patterns, 'add' to manually add a pattern, 'remove' to delete one, or 'clear' to reset the playbook. Only available when ACE is enabled.",
    parameters: z.object({
      action: z.enum(["list", "add", "remove", "clear", "prune"]).describe("Action to perform on the playbook"),
      section: Playbook.SectionSchema.optional().describe(
        "Section for add action (strategies, pitfalls, snippets, api_knowledge)",
      ),
      content: z.string().optional().describe("Content for add action"),
      id: z.string().optional().describe("Bullet ID for remove action"),
    }),
    async execute(args, ctx) {
      const enabled = await ACE.isEnabled()
      if (!enabled) {
        return {
          title: "ACE Disabled",
          output: 'ACE is not enabled. Add `"experimental": { "ace": true }` to your opencode.json to enable it.',
          metadata: {},
        }
      }

      let output: string
      switch (args.action) {
        case "list":
          output = await ACE.listPatterns()
          break
        case "add":
          if (!args.section || !args.content) {
            output = "Error: Both 'section' and 'content' are required for add action"
          } else {
            output = await ACE.addPattern(args.section, args.content)
          }
          break
        case "remove":
          if (!args.id) {
            output = "Error: 'id' is required for remove action"
          } else {
            output = await ACE.removePattern(args.id)
          }
          break
        case "clear":
          output = await ACE.clearPlaybook()
          break
        case "prune":
          output = await ACE.prunePlaybook()
          break
        default:
          output = "Unknown action"
      }

      return {
        title: `Playbook ${args.action}`,
        output,
        metadata: {},
      }
    },
  }
})
