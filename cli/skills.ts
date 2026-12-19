import { readFileSync } from 'node:fs'
import type { Command } from '@commander-js/extra-typings'

const names = ['core', 'automation'] as const
declare const __CANVAS_SKILLS__: Record<(typeof names)[number], string>

export function registerSkills(program: Command) {
  const skills = program.command('skills').description('Read bundled agent guides offline')
  skills
    .command('list')
    .description('List available guides')
    .action(() => {
      console.log(names.join('\n'))
    })
  skills
    .command('get')
    .description('Print the guide as Markdown')
    .argument('<name>', 'core or automation')
    .action((name, _options, command) => {
      if (name !== 'core' && name !== 'automation')
        return command.error('Expected core or automation.')
      process.stdout.write(
        typeof __CANVAS_SKILLS__ === 'undefined'
          ? readFileSync(new URL(`../skills/canvas-${name}/SKILL.md`, import.meta.url))
          : __CANVAS_SKILLS__[name],
      )
    })
}
