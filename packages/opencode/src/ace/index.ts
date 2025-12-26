/**
 * ACE (Agentic Context Engineering) for OpenCode
 *
 * This module implements the ACE pattern:
 * 1. Captures tool execution errors (especially bash failures)
 * 2. Reflects on errors using a two-step Reflector → Curator flow
 * 3. Builds a self-updating Playbook of learned patterns
 * 4. Injects the Playbook into future agent contexts
 */

import path from "path"
import { Instance } from "@/project/instance"
import { Config } from "@/config/config"
import { Log } from "@/util/log"
import { Playbook } from "./playbook"
import { Reflector } from "./reflector"

export { Playbook }

const log = Log.create({ service: "ace" })

// Queue file for pending reflections (processed on next session start)
const QUEUE_FILE = ".opencode/reflection-queue.json"

export namespace ACE {
  let storage: Playbook.Storage | undefined

  function getStorage(): Playbook.Storage {
    if (!storage) {
      storage = new Playbook.Storage(Instance.directory)
    }
    return storage
  }

  function getQueuePath(): string {
    return path.join(Instance.directory, QUEUE_FILE)
  }

  export async function isEnabled(): Promise<boolean> {
    const config = await Config.get()
    return config.experimental?.ace === true
  }

  /**
   * Process any pending reflections from the queue file.
   * Called on session start.
   */
  export async function processPendingReflections(): Promise<void> {
    if (!(await isEnabled())) return

    const queuePath = getQueuePath()
    const file = Bun.file(queuePath)
    if (!(await file.exists())) return

    try {
      const queue = (await file.json()) as Reflector.ErrorTrace[]
      if (!Array.isArray(queue) || queue.length === 0) return

      log.info("processing pending reflections", { count: queue.length })

      // Clear the queue file first to avoid reprocessing on crash
      await Bun.write(queuePath, "[]")

      // Process each trace
      for (const trace of queue) {
        await Reflector.reflect(trace).catch((err) => {
          log.error("failed to process queued reflection", { error: err })
        })
      }

      log.info("completed pending reflections")
    } catch (err) {
      log.error("failed to read reflection queue", { error: err })
    }
  }

  /**
   * Add a reflection to the queue for later processing
   */
  async function queueReflection(trace: Reflector.ErrorTrace): Promise<void> {
    const queuePath = getQueuePath()
    const file = Bun.file(queuePath)

    let queue: Reflector.ErrorTrace[] = []
    if (await file.exists()) {
      queue = (await file.json().catch(() => [])) as Reflector.ErrorTrace[]
    }

    queue.push(trace)

    // Limit queue size to prevent unbounded growth
    if (queue.length > 20) {
      queue = queue.slice(-20)
    }

    await Bun.write(queuePath, JSON.stringify(queue, null, 2))
    log.info("queued reflection for later processing", { queueSize: queue.length })
  }

  // Track if we've processed pending reflections this session
  let processedPending = false

  /**
   * Get formatted playbook content for injection into system prompt
   */
  export async function getPlaybookContent(): Promise<string | undefined> {
    if (!(await isEnabled())) return undefined

    // Process any pending reflections from previous sessions (once per session)
    // This is awaited to ensure reflections complete before the session continues
    if (!processedPending) {
      processedPending = true
      await processPendingReflections().catch((err) => {
        log.error("failed to process pending reflections", { error: err })
      })
    }

    try {
      const store = getStorage()
      const playbook = await store.load()
      if (playbook.bullets.length === 0) return undefined

      const formatted = store.format(playbook)

      // Track usage stats (don't await to avoid slowing down)
      for (const bullet of playbook.bullets) {
        store.updateBulletStats(bullet.id, "used").catch(() => {})
      }

      log.info("injecting playbook into system prompt", { bulletCount: playbook.bullets.length })
      return `<playbook>
The following are learned patterns from previous sessions in this project.
Consult these before taking action to avoid repeating past mistakes:

${formatted}
</playbook>`
    } catch (err) {
      log.error("failed to get playbook content", { error: err })
      return undefined
    }
  }

  /**
   * Handle tool execution result and trigger reflection if needed
   */
  export async function onToolResult(input: {
    tool: string
    sessionID: string
    callID: string
    output: string
    metadata?: Record<string, unknown>
    args?: Record<string, unknown>
  }): Promise<void> {
    if (!(await isEnabled())) return

    // Only process bash tool failures
    if (input.tool !== "bash") return

    const exitCode = input.metadata?.exit
    if (typeof exitCode !== "number" || exitCode === 0) return

    log.info("detected bash error, queuing for reflection", {
      exitCode,
      sessionID: input.sessionID,
    })

    // Extract command from args (tool input parameters)
    const command = typeof input.args?.command === "string" ? input.args.command : ""

    const trace: Reflector.ErrorTrace = {
      tool: input.tool,
      input: command,
      output: input.output,
      exitCode,
      sessionID: input.sessionID,
      callID: input.callID,
    }

    // Try to run reflection immediately, but also queue for later in case process exits
    queueReflection(trace).catch(() => {})

    // Run reflection in background
    Reflector.reflect(trace)
      .then(async () => {
        // If successful, remove from queue
        const queuePath = getQueuePath()
        const file = Bun.file(queuePath)
        if (await file.exists()) {
          const queue = (await file.json().catch(() => [])) as Reflector.ErrorTrace[]
          const filtered = queue.filter((t) => t.callID !== trace.callID)
          await Bun.write(queuePath, JSON.stringify(filtered, null, 2))
        }
      })
      .catch((err) => {
        log.error("reflection failed", { error: err })
      })
  }

  // Playbook management functions for the tool
  export async function listPatterns(): Promise<string> {
    const store = getStorage()
    const playbook = await store.load()
    if (playbook.bullets.length === 0) {
      return "Playbook is empty. Patterns will be learned automatically from tool execution errors."
    }
    return [
      `Playbook contains ${playbook.bullets.length} patterns:`,
      "",
      store.format(playbook),
      "",
      `Estimated tokens: ${store.estimateTokens(playbook)}`,
    ].join("\n")
  }

  export async function addPattern(section: Playbook.Section, content: string): Promise<string> {
    const store = getStorage()
    const id = await store.addBullet({
      section,
      content,
      source: { sessionID: "manual", timestamp: Date.now() },
      stats: { helpful: 0, harmful: 0, used: 0 },
    })
    return `Added new ${section} pattern with ID: ${id}`
  }

  export async function removePattern(id: string): Promise<string> {
    const store = getStorage()
    const removed = await store.removeBullet(id)
    return removed ? `Removed pattern ${id}` : `Pattern ${id} not found`
  }

  export async function clearPlaybook(): Promise<string> {
    const store = getStorage()
    await store.clear()
    return "Playbook cleared"
  }

  export async function prunePlaybook(): Promise<string> {
    const store = getStorage()
    const removed = await store.prune()
    return removed > 0
      ? `Pruned ${removed} harmful patterns (where harmful > helpful count)`
      : "No patterns needed pruning"
  }
}
