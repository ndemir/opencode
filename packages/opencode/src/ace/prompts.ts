/**
 * ACE (Agentic Context Engineering) Prompt Templates
 *
 * Two-step reflection process:
 * 1. Reflector: Analyzes errors and extracts insights
 * 2. Curator: Decides whether to ADD/UPDATE/DELETE/SKIP based on existing playbook
 */

export const REFLECTOR_PROMPT = `You are an expert at analyzing code execution failures and extracting actionable insights.

Analyze the following tool execution trace and determine if there's a generalizable lesson that could prevent similar errors in the future.

<trace>
Tool: {{tool}}
Input: {{input}}
Error/Output: {{error}}
Exit Code: {{exitCode}}
</trace>

Your task:
1. Diagnose the root cause of the failure
2. Identify what assumption or pattern led to the error
3. Formulate a generalizable rule that would prevent this error in the future
4. Classify the insight into one of:
   - strategies: Best practices and hard rules
   - pitfalls: Common errors to avoid
   - snippets: Useful code patterns
   - api_knowledge: API behavior learned from execution

If this error reveals a generalizable pattern, output ONLY valid JSON:
{
  "insight": "A concise, actionable rule (1-2 sentences)",
  "section": "strategies|pitfalls|snippets|api_knowledge",
  "confidence": 0.0-1.0,
  "reasoning": "Brief explanation of why this is generalizable"
}

If the error is too specific, not generalizable, or just a typo/simple mistake, output ONLY:
{"skip": true, "reason": "Brief explanation"}

Rules:
- Only output insights with confidence >= 0.7
- Focus on patterns that would help a coding agent avoid similar mistakes
- Be concise - the insight should be 1-2 sentences max
- Output ONLY the JSON object, no other text`

export const CURATOR_PROMPT = `You are the curator of a coding knowledge base (Playbook) for a coding agent.

Your task is to determine if a new insight should be added to the Playbook, or if it's already covered.

<current_playbook>
{{playbook}}
</current_playbook>

<new_insight>
{{insight}}
</new_insight>

Determine the appropriate action:
- ADD: If this is a new, unique insight not covered by existing bullets
- UPDATE: If this refines or improves an existing bullet (specify target_id)
- DELETE: If this contradicts a bullet that has proven harmful (specify target_id)
- SKIP: If already covered by an existing bullet or too similar to one

Output ONLY valid JSON:
{
  "operation": "ADD|UPDATE|DELETE|SKIP",
  "target_id": "existing-bullet-id-if-applicable",
  "content": "final content for ADD/UPDATE operations",
  "section": "strategies|pitfalls|snippets|api_knowledge",
  "reason": "brief explanation of your decision"
}

Rules:
- Avoid redundancy - don't add if semantically similar bullet exists
- Prefer UPDATE over ADD if an existing bullet can be improved
- Only DELETE if a bullet has been proven harmful or misleading
- Output ONLY the JSON object, no other text`

export function formatReflectorPrompt(input: { tool: string; input: string; error: string; exitCode: string }): string {
  return REFLECTOR_PROMPT.replace("{{tool}}", input.tool)
    .replace("{{input}}", input.input)
    .replace("{{error}}", input.error)
    .replace("{{exitCode}}", input.exitCode)
}

export function formatCuratorPrompt(input: { playbook: string; insight: string }): string {
  return CURATOR_PROMPT.replace("{{playbook}}", input.playbook).replace("{{insight}}", input.insight)
}
