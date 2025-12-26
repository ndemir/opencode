/**
 * ACE Reflector - Background LLM calls for error reflection
 *
 * This module handles the two-step Reflector → Curator flow:
 * 1. Reflector: Analyzes errors and extracts insights
 * 2. Curator: Decides whether to ADD/UPDATE/DELETE/SKIP based on existing playbook
 *
 * Uses the AI SDK directly to avoid circular dependencies with Session.
 */

import { generateText } from "ai"
import { Provider } from "@/provider/provider"
import { Log } from "@/util/log"
import { Playbook } from "./playbook"
import { formatReflectorPrompt, formatCuratorPrompt } from "./prompts"
import { Instance } from "@/project/instance"

const log = Log.create({ service: "ace.reflector" })

export namespace Reflector {
  export interface ErrorTrace {
    tool: string
    input: string
    output: string
    exitCode: number
    sessionID: string
    callID: string
  }

  interface ReflectorResult {
    insight: string
    section: Playbook.Section
    confidence: number
    reasoning: string
  }

  interface CuratorResult {
    operation: "ADD" | "UPDATE" | "DELETE" | "SKIP"
    target_id?: string
    content?: string
    section?: Playbook.Section
    reason: string
  }

  /**
   * Run the two-step reflection flow on an error trace
   */
  export async function reflect(trace: ErrorTrace): Promise<void> {
    log.info("starting reflection", { tool: trace.tool, exitCode: trace.exitCode })

    const storage = new Playbook.Storage(Instance.directory)

    // Step 1: Run Reflector to extract insight
    const insight = await runReflector(trace)
    if (!insight) {
      log.info("reflector skipped - no generalizable insight")
      return
    }

    log.info("reflector extracted insight", { insight: insight.insight, section: insight.section })

    // Step 2: Run Curator to decide action
    const playbook = await storage.load()
    const action = await runCurator(insight, storage.format(playbook))
    if (!action || action.operation === "SKIP") {
      log.info("curator skipped", { reason: action?.reason ?? "unknown" })
      return
    }

    log.info("curator decision", { operation: action.operation, reason: action.reason })

    // Apply the action
    switch (action.operation) {
      case "ADD":
        if (action.content && action.section) {
          await storage.addBullet({
            section: action.section,
            content: action.content,
            source: { sessionID: trace.sessionID, timestamp: Date.now() },
            stats: { helpful: 0, harmful: 0, used: 0 },
          })
          log.info("added new bullet", { section: action.section })
        }
        break

      case "UPDATE":
        if (action.target_id && action.content) {
          const current = await storage.load()
          const bullet = current.bullets.find((b) => b.id === action.target_id)
          if (bullet) {
            bullet.content = action.content
            if (action.section) bullet.section = action.section
            await storage.save(current)
            log.info("updated bullet", { id: action.target_id })
          }
        }
        break

      case "DELETE":
        if (action.target_id) {
          await storage.removeBullet(action.target_id)
          log.info("deleted bullet", { id: action.target_id })
        }
        break
    }
  }

  async function runReflector(trace: ErrorTrace): Promise<ReflectorResult | undefined> {
    const model = await getReflectionModel()
    if (!model) {
      log.warn("no model available for reflection")
      return undefined
    }

    const prompt = formatReflectorPrompt({
      tool: trace.tool,
      input: trace.input,
      error: trace.output,
      exitCode: String(trace.exitCode),
    })

    const result = await generateText({
      model: await Provider.getLanguage(model),
      messages: [{ role: "user", content: prompt }],
      maxRetries: 1,
    }).catch((err) => {
      log.error("reflector LLM call failed", { error: err })
      return undefined
    })

    if (!result) return undefined

    const parsed = parseJSON<ReflectorResult | { skip: boolean; reason: string }>(result.text)
    if (!parsed) return undefined

    if ("skip" in parsed) {
      log.info("reflector decided to skip", { reason: parsed.reason })
      return undefined
    }

    if (parsed.confidence < 0.7) {
      log.info("reflector confidence too low", { confidence: parsed.confidence })
      return undefined
    }

    return parsed as ReflectorResult
  }

  async function runCurator(insight: ReflectorResult, currentPlaybook: string): Promise<CuratorResult | undefined> {
    const model = await getReflectionModel()
    if (!model) return undefined

    const prompt = formatCuratorPrompt({
      playbook: currentPlaybook || "(empty)",
      insight: JSON.stringify(insight),
    })

    const result = await generateText({
      model: await Provider.getLanguage(model),
      messages: [{ role: "user", content: prompt }],
      maxRetries: 1,
    }).catch((err) => {
      log.error("curator LLM call failed", { error: err })
      return undefined
    })

    if (!result) return undefined

    return parseJSON<CuratorResult>(result.text)
  }

  async function getReflectionModel(): Promise<Provider.Model | undefined> {
    const providers = await Provider.list()

    // Priority: free/cheap models first
    const priorities = [
      {
        id: "opencode",
        filter: (modelId: string, model: { cost: { input: number } }) =>
          model.cost.input === 0 || modelId.includes("haiku") || modelId.includes("flash"),
      },
      { id: "anthropic", filter: (modelId: string) => modelId.includes("haiku") },
      { id: "google", filter: (modelId: string) => modelId.includes("flash") },
    ]

    for (const { id, filter } of priorities) {
      const provider = providers[id]
      if (!provider) continue
      for (const [modelId, model] of Object.entries(provider.models)) {
        if (filter(modelId, model as any)) {
          return Provider.getModel(id, modelId).catch(() => undefined)
        }
      }
    }

    // Fallback to any small model
    for (const provider of Object.values(providers)) {
      const small = await Provider.getSmallModel(provider.id).catch(() => undefined)
      if (small) return small
    }

    return undefined
  }

  function parseJSON<T>(text: string): T | undefined {
    // Extract JSON from potential markdown code blocks
    const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/) || text.match(/(\{[\s\S]*\})/)
    const jsonStr = jsonMatch ? jsonMatch[1].trim() : text.trim()

    try {
      return JSON.parse(jsonStr)
    } catch {
      log.warn("failed to parse JSON response", { text: jsonStr.substring(0, 200) })
      return undefined
    }
  }
}
