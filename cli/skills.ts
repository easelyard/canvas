import { readFileSync } from 'node:fs'
import { Argument, type Command } from '@commander-js/extra-typings'
import { skillNames } from '../shared/skills.ts'

declare const __CANVAS_SKILLS__: Record<(typeof skillNames)[number], string>

export function registerSkills(program: Command) {
  const skills = program.command('skills').description('Read bundled agent guides offline')
  skills
    .command('list')
    .description('List available guides')
    .action(() => {
      console.log(skillNames.join('\n'))
    })
  skills
    .command('get')
    .description('Print the guide as Markdown')
    .addArgument(new Argument('<name>', 'guide to print').choices(skillNames))
    .action((name) => {
      process.stdout.write(
        typeof __CANVAS_SKILLS__ === 'undefined'
          ? readFileSync(new URL(`../skills/canvas-${name}/SKILL.md`, import.meta.url))
          : __CANVAS_SKILLS__[name],
      )
    })
}
