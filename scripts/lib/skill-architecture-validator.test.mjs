import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'

import {
  auditRepository,
  extractFirstPartySkillsFromTypeScript,
  extractSkillDescription,
  formatDiagnostics,
  parseSkillMarkdown,
  THIRD_PARTY_PLUGINS,
  validateArchitecture,
} from './skill-architecture-validator.mjs'

const temporaryRoots = []

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function temporaryRepository() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'catimation-skill-architecture-'))
  temporaryRoots.push(root)
  return root
}

async function put(root, relativePath, content) {
  const file = path.join(root, ...relativePath.split('/'))
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content, 'utf8')
  return file
}

function skill(name, description, body = '', budget = 'fast') {
  return `---
name: ${name}
description: >-
  ${description}
---
<!-- skill-budget: ${budget} -->
# ${name}
${body}
`
}

test('parseSkillMarkdown parses folded frontmatter and the body budget marker', () => {
  const parsed = parseSkillMarkdown(
    skill('example-skill', 'First line\n  second line', 'Use `helper-skill` when needed.', 'standard'),
    'C:\\repo\\skills\\example-skill\\SKILL.md',
  )

  assert.equal(parsed.name, 'example-skill')
  assert.equal(parsed.description, 'First line second line')
  assert.equal(parsed.budget, 'standard')
  assert.match(parsed.body, /helper-skill/)
  assert.equal(parsed.path, 'C:/repo/skills/example-skill/SKILL.md')
})

test('extractFirstPartySkillsFromTypeScript decodes escaped template literals', () => {
  const source = [
    'const SAMPLE_SKILL_CONTENT = `---',
    'name: sample',
    'description: sample description',
    '---',
    'Use \\`tool\\` at C:\\\\tmp. Keep \\${placeholder} literal.',
    '`',
  ].join('\n')

  const extracted = extractFirstPartySkillsFromTypeScript(source, 'src/main/agent/generated.ts')

  assert.equal(extracted.length, 1)
  assert.equal(extracted[0].name, 'sample')
  assert.match(extracted[0].content, /Use `tool` at C:\\tmp\. Keep \$\{placeholder\} literal\./)
})

test('detects broad implicit generation entry collisions and forbidden descriptions', () => {
  const diagnostics = validateArchitecture({
    skills: [
      {
        path: 'resources/plugins/core/skills/catimation-image/SKILL.md',
        content: skill(
          'catimation-image',
          'Trigger whenever the user asks to generate an image.',
        ),
      },
      {
        path: 'resources/plugins/director/skills/wide-router/SKILL.md',
        content: skill(
          'wide-router',
          'MUST be loaded EVERY time. Use whenever generating ANY image/video.',
        ),
      },
    ],
    hooks: [],
    firstParty: { sourceExists: true, generatedExists: true, sourceSkills: [], generatedSkills: [] },
  })
  const codes = diagnostics.map((item) => item.code)

  assert.ok(codes.includes('IMPLICIT_GENERATION_ENTRY_COLLISION'))
  assert.ok(codes.includes('DESCRIPTION_FORBIDDEN_TRIGGER'))
})

test('detects explicit dependency cycles with a readable route', () => {
  const diagnostics = validateArchitecture({
    skills: [
      { path: 'skills/a/SKILL.md', content: skill('a', 'Technique A.', 'Load `b`.') },
      { path: 'skills/b/SKILL.md', content: skill('b', 'Technique B.', 'Return to `a`.') },
    ],
    hooks: [],
    firstParty: { sourceExists: true, generatedExists: true, sourceSkills: [], generatedSkills: [] },
  })
  const cycle = diagnostics.find((item) => item.code === 'DEPENDENCY_CYCLE')

  assert.ok(cycle)
  assert.match(cycle.message, /a -> b -> a/)
})

test('detects a craft Skill mandatory back-edge to an orchestrator', () => {
  const diagnostics = validateArchitecture({
    skills: [
      {
        path: 'skills/director-orchestrator/SKILL.md',
        content: skill('director-orchestrator', 'Routes complex directing work.', '', 'pro'),
      },
      {
        path: 'skills/animation-craft/SKILL.md',
        content: skill(
          'animation-craft',
          'Animation timing craft.',
          'Before writing any prompt, MUST load `director-orchestrator`.',
        ),
      },
    ],
    hooks: [],
    firstParty: { sourceExists: true, generatedExists: true, sourceSkills: [], generatedSkills: [] },
  })

  assert.ok(diagnostics.some((item) => item.code === 'CRAFT_FORCED_ORCHESTRATOR_BACK_EDGE'))
})

test('detects whole-SKILL hook injection and oversized static context', () => {
  const diagnostics = validateArchitecture(
    {
      skills: [],
      hooks: [
        {
          path: 'resources/plugins/video/hooks/session-start',
          content:
            'skill=$(cat "${PLUGIN_ROOT}/skills/sd2-pe/SKILL.md")\n' +
            `session_context="${'x'.repeat(80)}\${skill}"\n`,
        },
      ],
      firstParty: {
        sourceExists: true,
        generatedExists: true,
        sourceSkills: [],
        generatedSkills: [],
      },
    },
    { maxHookInjectionChars: 32 },
  )
  const codes = diagnostics.map((item) => item.code)

  assert.ok(codes.includes('HOOK_CATS_SKILL'))
  assert.ok(codes.includes('HOOK_INJECTION_TOO_LARGE'))
})

test('enforces description length, broad-trigger phrases, and generic model-list tails', () => {
  const diagnostics = validateArchitecture(
    {
      skills: [
        {
          path: 'skills/verbose/SKILL.md',
          content: skill(
            'verbose',
            'MUST run EVERY time for ANY video. Applies to models: Sora, Veo, Runway, Kling, Seedance, Hailuo.',
          ),
        },
      ],
      hooks: [],
      firstParty: {
        sourceExists: true,
        generatedExists: true,
        sourceSkills: [],
        generatedSkills: [],
      },
    },
    { maxDescriptionChars: 60 },
  )
  const codes = diagnostics.map((item) => item.code)

  assert.ok(codes.includes('DESCRIPTION_TOO_LONG'))
  assert.ok(codes.includes('DESCRIPTION_FORBIDDEN_TRIGGER'))
  assert.ok(codes.includes('DESCRIPTION_MODEL_LIST_TAIL'))
})

test('enforces fast, standard, pro, and studio dependency budgets', () => {
  const skills = [
    {
      path: 'skills/fast-owner/SKILL.md',
      content: skill('fast-owner', 'Fast helper.', 'Use `a` and `b`.', 'fast'),
    },
    {
      path: 'skills/standard-owner/SKILL.md',
      content: skill('standard-owner', 'Standard helper.', 'Use `a`, `b`, `c`, and `d`.', 'standard'),
    },
    {
      path: 'skills/pro-owner/SKILL.md',
      content: skill(
        'pro-owner',
        'Pro helper.',
        'Use `a`, `b`, `c`, `d`, `e`, `f`, `g`, and `h`.',
        'pro',
      ),
    },
    {
      path: 'skills/not-film/SKILL.md',
      content: skill('not-film', 'Wrong studio owner.', '', 'studio'),
    },
    ...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((name) => ({
      path: `skills/${name}/SKILL.md`,
      content: skill(name, `Helper ${name}.`),
    })),
  ]
  const diagnostics = validateArchitecture({
    skills,
    hooks: [],
    firstParty: { sourceExists: true, generatedExists: true, sourceSkills: [], generatedSkills: [] },
  })
  const budgetCodes = diagnostics
    .filter((item) => item.code.startsWith('BUDGET_'))
    .map((item) => item.code)

  assert.equal(budgetCodes.filter((code) => code === 'BUDGET_FANOUT_EXCEEDED').length, 3)
  assert.ok(budgetCodes.includes('BUDGET_STUDIO_OWNER'))
})

// 入口走独立上限(10),不跟 pro 走。历史上 pro 被从 5 抬到 6 再到 7,三次全是被入口
// 顶上去的,每抬一次都顺带放宽了真正该被约束的叶子 —— 分档就是为了止住这个棘轮。
test('generation entries get their own fanout ceiling, separate from pro', () => {
  const helpers = Array.from({ length: 12 }, (_, i) => `h${i}`)
  const refs = helpers.map((n) => `\`${n}\``).join(', ')
  const skillFiles = (count) => [
    {
      path: 'skills/catimation-image/SKILL.md',
      content: skill(
        'catimation-image',
        'Image entry.',
        `Use ${helpers.slice(0, count).map((n) => `\`${n}\``).join(', ')}.`,
        'pro',
      ),
    },
    ...helpers.map((name) => ({
      path: `skills/${name}/SKILL.md`,
      content: skill(name, `Helper ${name}.`),
    })),
  ]
  const fanoutCodes = (count) =>
    validateArchitecture({
      skills: skillFiles(count),
      hooks: [],
      firstParty: { sourceExists: true, generatedExists: true, sourceSkills: [], generatedSkills: [] },
    })
      .filter((item) => item.code === 'BUDGET_FANOUT_EXCEEDED')
      .map((item) => item.message)

  // 9 条边:pro(7)会拦,入口档(10)不拦 —— 证明走的是入口那条分支。
  assert.equal(fanoutCodes(9).length, 0)
  // 11 条边:超过入口档,必须报,且标签是 entry 而不是 budget pro。
  const over = fanoutCodes(11)
  assert.equal(over.length, 1)
  assert.match(over[0], /\(entry\) references 11 skills \(max 10\)/)
  assert.doesNotMatch(over[0], /budget pro/)
  assert.ok(refs.length > 0)
})

// 正文限长:单份 skill 写不进 20k 字符就该拆成 references/*.md 按任务加载。
// 加载后整份正文都进上下文,体量一大模型就只记得它 —— sd25-pe 28k 正文冲掉入口流程
// 与人物锚点就是实例。棘轮表只给历史超标者,只许缩不许涨。
test('enforces the skill body length budget and the shrink-only debt ratchet', () => {
  const run = (bodyLength, name = 'oversized', debt = {}) =>
    validateArchitecture(
      {
        skills: [
          {
            path: `resources/plugins/p/skills/${name}/SKILL.md`,
            content: skill(name, 'A helper.', '汉'.repeat(bodyLength)),
          },
        ],
        hooks: [],
        firstParty: { sourceExists: true, generatedExists: true, sourceSkills: [], generatedSkills: [] },
      },
      { maxSkillBodyChars: 100, skillBodyDebt: debt },
    ).filter((item) => item.code === 'SKILL_BODY_TOO_LONG')

  assert.equal(run(50).length, 0)
  const over = run(150)
  assert.equal(over.length, 1)
  assert.match(over[0].message, /\(max 100\)/)
  assert.match(over[0].message, /references\/\*\.md/)

  // 钉在棘轮里的旧账:不超过钉住的体量就不报,超过钉住的体量才报,报的是 debt pin。
  assert.equal(run(150, 'legacy-giant', { 'legacy-giant': 200 }).length, 0)
  const grown = run(260, 'legacy-giant', { 'legacy-giant': 200 })
  assert.equal(grown.length, 1)
  assert.match(grown[0].message, /above its debt pin 200/)
})

// 第三方原样上架的插件(nai5-prompting 是 GPL、novelai-assistant 是 MIT)不是我们写的,
// 也不能为了过审计去改它们 —— 改了就不再是上游原样、更新不了。所以这三道「我们自己的
// 编排纪律」(正文限长 / 引用环 / 引用条数)对它们不适用;但「它会不会冒充生成入口」、
// description 的长度与宽触发词仍然查,因为那是会影响我们自己路由的。
function thirdPartyRun(pathPrefix, extraOptions = {}) {
  const long = '汉'.repeat(150)
  return validateArchitecture(
    {
      skills: [
        {
          path: `${pathPrefix}/alpha/SKILL.md`,
          content: skill('alpha', 'Alpha helper.', `Needs \`beta\` and \`gamma\`. ${long}`),
        },
        {
          path: `${pathPrefix}/beta/SKILL.md`,
          content: skill('beta', 'Beta helper.', 'Back to `alpha`.'),
        },
        { path: `${pathPrefix}/gamma/SKILL.md`, content: skill('gamma', 'Gamma helper.') },
      ],
      hooks: [],
      firstParty: { sourceExists: true, generatedExists: true, sourceSkills: [], generatedSkills: [] },
    },
    { maxSkillBodyChars: 100, ...extraOptions },
  )
}

test('third-party plugins are exempt from body length, cycles and fanout (and only they)', () => {
  const exemptCodes = ['SKILL_BODY_TOO_LONG', 'DEPENDENCY_CYCLE', 'BUDGET_FANOUT_EXCEEDED']
  const codes = (diagnostics) => diagnostics.map((item) => item.code)

  // 对照:自家插件同样的内容,三道闸都要响。
  const own = codes(thirdPartyRun('resources/plugins/own-plugin/skills'))
  for (const code of exemptCodes) assert.ok(own.includes(code), `own plugin should trip ${code}`)

  // 名单里的第三方插件:三道闸全部不报。
  const exempt = codes(
    thirdPartyRun('resources/plugins/novelai-nai5/skills', {
      thirdPartyPlugins: ['novelai-nai5'],
      // 把 fast 档上限压到 1 的现状下,alpha 引用了 2 个仍然不报。
    }),
  )
  for (const code of exemptCodes) assert.ok(!exempt.includes(code), `third-party should not trip ${code}`)
})

test('third-party exemption is matched on the plugin directory, not on a name prefix or other roots', () => {
  const options = { thirdPartyPlugins: ['novelai-nai5'] }
  const trips = (pathPrefix) =>
    thirdPartyRun(pathPrefix, options).some((item) => item.code === 'SKILL_BODY_TOO_LONG')

  assert.equal(trips('resources/plugins/novelai-nai5/skills'), false)
  // 名字只是前缀相同 / 顶层镜像 / codex 镜像 / 别的插件:一律不享受豁免。
  assert.equal(trips('resources/plugins/novelai-nai5-extra/skills'), true)
  assert.equal(trips('resources/plugins/other/skills'), true)
  assert.equal(trips('skills'), true)
  assert.equal(trips('resources/codex-skills'), true)
  // 路径里「碰巧」出现同名目录也不行:必须正好是 resources/plugins/<名>/skills/ 开头。
  assert.equal(trips('skills/novelai-nai5/skills'), true)
  assert.equal(trips('resources/codex-skills/novelai-nai5/skills'), true)
  assert.equal(trips('vendor/resources/plugins/novelai-nai5/skills'), true)
})

test('third-party skills still answer to third-party description limits and the entry-ownership rule', () => {
  const diagnostics = validateArchitecture(
    {
      skills: [
        {
          path: 'resources/plugins/novelai-nai5/skills/greedy/SKILL.md',
          content: skill('greedy', 'Use whenever the user wants to generate any image.', '正文'),
        },
        {
          path: 'resources/plugins/novelai-nai5/skills/ok-medium/SKILL.md',
          content: skill('ok-medium', 'x'.repeat(600), '正文'),
        },
        {
          path: 'resources/plugins/novelai-nai5/skills/wordy/SKILL.md',
          content: skill('wordy', 'x'.repeat(1100), '正文'),
        },
      ],
      hooks: [],
      firstParty: { sourceExists: true, generatedExists: true, sourceSkills: [], generatedSkills: [] },
    },
    { thirdPartyPlugins: ['novelai-nai5'] },
  )
  const codes = diagnostics.map((item) => item.code)

  assert.ok(codes.includes('IMPLICIT_GENERATION_ENTRY_COLLISION'))
  assert.ok(codes.includes('DESCRIPTION_TOO_LONG'))
  assert.equal(
    diagnostics.some((item) => item.path?.includes('ok-medium') && item.code === 'DESCRIPTION_TOO_LONG'),
    false,
  )
})

test('the shipped third-party list is exactly the reviewed packages', () => {
  assert.deepEqual([...THIRD_PARTY_PLUGINS].sort(), ['blender-skills', 'novelai-assistant', 'novelai-nai5'])
})

test('reports missing first-party source/generated inputs and content parity drift', () => {
  const sourceContent = skill('catimation-image', 'Source copy.')
  const missing = validateArchitecture({
    skills: [],
    hooks: [],
    firstParty: {
      sourceExists: false,
      generatedExists: false,
      sourceSkills: [],
      generatedSkills: [],
    },
  })
  const drift = validateArchitecture({
    skills: [],
    hooks: [],
    firstParty: {
      sourceExists: true,
      generatedExists: true,
      sourceSkills: [{ path: 'resources/first-party-skills/catimation-image/SKILL.md', content: sourceContent }],
      generatedSkills: [
        { path: 'src/main/agent/generated/firstPartySkills.generated.ts', content: `${sourceContent}\nchanged` },
      ],
    },
  })

  assert.equal(
    missing.filter((item) => item.code === 'FIRST_PARTY_PARITY_INPUT_MISSING').length,
    2,
  )
  assert.ok(drift.some((item) => item.code === 'FIRST_PARTY_PARITY_MISMATCH'))
})

test('detects drift between duplicate plugin, codex, top-level, and inline copies', () => {
  const canonical = skill('shared-skill', 'Canonical copy.')
  const diagnostics = validateArchitecture({
    skills: [
      { path: 'resources/plugins/p/skills/shared-skill/SKILL.md', content: canonical },
      { path: 'resources/codex-skills/shared-skill/SKILL.md', content: canonical },
      { path: 'skills/shared-skill/SKILL.md', content: canonical.replace('Canonical', 'Drifted') },
    ],
    hooks: [],
    firstParty: { sourceExists: true, generatedExists: true, sourceSkills: [], generatedSkills: [] },
  })

  assert.ok(diagnostics.some((item) => item.code === 'SKILL_COPY_DRIFT'))
})

test('auditRepository scans all roots with Windows-compatible paths', async () => {
  const root = await temporaryRepository()
  const source = skill('catimation-image', 'Trigger whenever the user asks to generate an image.')
  await put(root, 'resources/plugins/core/skills/catimation-image/SKILL.md', source)
  await put(root, 'resources/codex-skills/catimation-image/SKILL.md', source)
  await put(root, 'skills/catimation-image/SKILL.md', source)
  await put(root, 'resources/first-party-skills/catimation-image/SKILL.md', source)
  await put(
    root,
    'src/main/agent/generated/firstPartySkills.generated.ts',
    `const CATIMATION_IMAGE_SKILL_CONTENT = \`${source.replaceAll('`', '\\`')}\`\n`,
  )
  await put(root, 'src/main/agent/firstPartySkills.ts', '// no legacy inline content\n')
  await put(root, 'resources/plugins/core/hooks/session-start', 'session_context="short summary"\n')

  const result = await auditRepository(root)

  assert.equal(result.inventory.skills.length, 4)
  assert.equal(result.inventory.hooks.length, 1)
  assert.equal(result.diagnostics.length, 0, formatDiagnostics(result.diagnostics))
})

test('semantic trigger goldens stay model-eval data, with broad boundary coverage', async () => {
  const fixturePath = path.resolve(
    import.meta.dirname,
    '..',
    '..',
    'tests',
    'skill-architecture',
    'fixtures',
    'trigger-goldens.json',
  )
  const fixture = JSON.parse(await (await import('node:fs/promises')).readFile(fixturePath, 'utf8'))
  const tags = new Set(fixture.cases.flatMap((item) => item.tags))

  assert.equal(fixture.evaluation, 'semantic-model')
  assert.ok(fixture.cases.length >= 20)
  for (const requiredTag of [
    'single-image',
    'single-shot',
    'cinematic',
    'multi-shot',
    'character-consistency',
    'full-production',
    'question-only',
    'transcode',
  ]) {
    assert.ok(tags.has(requiredTag), `missing semantic boundary tag: ${requiredTag}`)
  }
  assert.ok(
    fixture.cases.every(
      (item) =>
        typeof item.prompt === 'string' &&
        Array.isArray(item.expected.shouldTrigger) &&
        Array.isArray(item.expected.shouldNotTrigger) &&
        ['fast', 'standard', 'pro', 'studio'].includes(item.expected.budget),
    ),
  )
})

test('extractSkillDescription handles single-line, quoted, folded (>-), literal (|), blank lines, and CRLF', () => {
  assert.equal(
    extractSkillDescription('---\nname: a\ndescription: Single line summary\n---\n# Body'),
    'Single line summary',
  )
  assert.equal(
    extractSkillDescription('---\nname: b\ndescription: "Quoted: summary"\n---\n# Body'),
    'Quoted: summary',
  )
  assert.equal(
    extractSkillDescription(
      '---\r\nname: nano-banana-3-pe\r\ndescription: >-\r\n  Nano Banana 3 official\r\n  best practices.\r\n---\r\n# Body',
    ),
    'Nano Banana 3 official best practices.',
  )
  assert.equal(
    extractSkillDescription(
      '---\nname: c\ndescription: |\n  First paragraph.\n\n  Second paragraph.\nother: kept\n---\n# Body',
    ),
    'First paragraph. Second paragraph.',
  )
  assert.equal(extractSkillDescription('# No frontmatter at all'), '')
})
