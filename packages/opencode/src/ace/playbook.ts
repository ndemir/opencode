/**
 * Playbook Storage
 *
 * Manages the ACE Playbook - a JSON file containing learned patterns.
 * Stored in .opencode/playbook.json within the project directory.
 */

import { z } from "zod"
import path from "path"

export namespace Playbook {
  export const SectionSchema = z.enum(["strategies", "pitfalls", "snippets", "api_knowledge"])
  export type Section = z.infer<typeof SectionSchema>

  export const BulletSchema = z.object({
    id: z.string(),
    section: SectionSchema,
    content: z.string(),
    source: z.object({
      sessionID: z.string(),
      tool: z.string().optional(),
      error: z.string().optional(),
      timestamp: z.number(),
    }),
    stats: z.object({
      helpful: z.number().default(0),
      harmful: z.number().default(0),
      used: z.number().default(0),
    }),
  })

  export const InfoSchema = z.object({
    version: z.number().default(1),
    bullets: BulletSchema.array().default([]),
    metadata: z.object({
      lastUpdated: z.number(),
      lastDedup: z.number().optional(),
    }),
  })

  export type Bullet = z.infer<typeof BulletSchema>
  export type Info = z.infer<typeof InfoSchema>

  export class Storage {
    private filepath: string
    private directory: string

    constructor(directory: string) {
      this.directory = directory
      this.filepath = path.join(directory, ".opencode", "playbook.json")
    }

    private async ensureDirectory(): Promise<void> {
      const dir = path.dirname(this.filepath)
      const dirFile = Bun.file(dir)
      if (!(await dirFile.exists())) {
        await Bun.$`mkdir -p ${dir}`.quiet()
      }
    }

    async load(): Promise<Info> {
      try {
        const content = await Bun.file(this.filepath).text()
        return InfoSchema.parse(JSON.parse(content))
      } catch {
        return {
          version: 1,
          bullets: [],
          metadata: { lastUpdated: Date.now() },
        }
      }
    }

    async save(playbook: Info): Promise<void> {
      await this.ensureDirectory()
      playbook.metadata.lastUpdated = Date.now()
      await Bun.write(this.filepath, JSON.stringify(playbook, null, 2))
    }

    async addBullet(bullet: Omit<Bullet, "id">): Promise<string> {
      const playbook = await this.load()
      const id = `${bullet.section}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      playbook.bullets.push({ ...bullet, id })
      await this.save(playbook)
      return id
    }

    async updateBullet(id: string, content: string): Promise<boolean> {
      const playbook = await this.load()
      const bullet = playbook.bullets.find((b) => b.id === id)
      if (!bullet) return false
      bullet.content = content
      await this.save(playbook)
      return true
    }

    async updateBulletStats(id: string, stat: "helpful" | "harmful" | "used"): Promise<void> {
      const playbook = await this.load()
      const bullet = playbook.bullets.find((b) => b.id === id)
      if (bullet) {
        bullet.stats[stat]++
        await this.save(playbook)
      }
    }

    async removeBullet(id: string): Promise<boolean> {
      const playbook = await this.load()
      const before = playbook.bullets.length
      playbook.bullets = playbook.bullets.filter((b) => b.id !== id)
      if (playbook.bullets.length === before) return false
      await this.save(playbook)
      return true
    }

    async clear(): Promise<void> {
      await this.save({
        version: 1,
        bullets: [],
        metadata: { lastUpdated: Date.now() },
      })
    }

    format(playbook?: Info): string {
      const pb = playbook ?? { bullets: [] }
      if (pb.bullets.length === 0) return "(empty)"

      const sections: Record<Section, Bullet[]> = {
        strategies: [],
        pitfalls: [],
        snippets: [],
        api_knowledge: [],
      }

      for (const bullet of pb.bullets) {
        sections[bullet.section].push(bullet)
      }

      const sectionTitles: Record<Section, string> = {
        strategies: "## Strategies & Rules",
        pitfalls: "## Common Pitfalls",
        snippets: "## Useful Snippets",
        api_knowledge: "## API Knowledge",
      }

      const lines: string[] = []
      for (const [section, title] of Object.entries(sectionTitles) as [Section, string][]) {
        if (sections[section].length > 0) {
          lines.push(title)
          for (const b of sections[section]) {
            lines.push(`- [${b.id}] ${b.content}`)
          }
          lines.push("")
        }
      }

      return lines.join("\n")
    }

    async prune(): Promise<number> {
      const playbook = await this.load()
      const before = playbook.bullets.length

      // Remove bullets where harmful > helpful
      playbook.bullets = playbook.bullets.filter((b) => b.stats.harmful <= b.stats.helpful)

      if (playbook.bullets.length < before) {
        playbook.metadata.lastDedup = Date.now()
        await this.save(playbook)
      }

      return before - playbook.bullets.length
    }

    estimateTokens(playbook?: Info): number {
      const formatted = this.format(playbook)
      // Rough estimate: ~4 chars per token
      return Math.ceil(formatted.length / 4)
    }
  }
}
