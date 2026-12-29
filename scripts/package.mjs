import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const cwd = mkdtempSync(join(tmpdir(), 'geos-consumer-'))
const run = (program, args) =>
  execFileSync(program, args, {
    cwd,
    timeout: 120000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
try {
  const archive = execFileSync('npm', ['pack', '--silent', '--pack-destination', cwd], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .at(-1)
  assert.match(archive, /^geos-typescript-.*\.tgz$/)
  const entries = run('tar', ['-tf', archive]).trim().split('\n')
  for (const file of [
    'README.md',
    'LICENSE',
    'NOTICE',
    'package.json',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/io.js',
    'dist/io.d.ts',
    'examples/parcels.mjs',
    'examples/typed.ts',
  ])
    assert.ok(entries.includes('package/' + file), file)
  assert.ok(
    entries.every((name) => /^package\/(dist\/|examples\/|README.md|package.json|LICENSE|NOTICE)/.test(name)),
  )
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ type: 'module', private: true }))
  run('npm', ['install', '--ignore-scripts', '--no-fund', '--no-audit', '--prefer-offline', './' + archive])
  const pkg = join(cwd, 'node_modules', 'geos-typescript')
  for (const example of ['parcels.mjs', 'typed.ts'])
    copyFileSync(join(pkg, 'examples', example), join(cwd, example))
  writeFileSync(
    join(cwd, 'usage.ts'),
    `
    import {STRtree,box,point,buffer,intersection,validate,makeValid,prepare, type Geometry, type GeometryInput, type Polygon} from 'geos-typescript'
    import {toWKT,fromWKT} from 'geos-typescript/io'
    const area: Polygon=box(0,0,4,4)
    const p={type:'Point',coordinates:[1,2]} as const
    const tree=new STRtree([p,point(1,3)])
    const row: number | undefined=tree.nearest(p)?.item.coordinates[0]
    const feature={type:'Feature',geometry:p,properties:{id:3}} as const
    const all:readonly GeometryInput[]=[feature,p,area]
    const other=new STRtree(all)
    const q: Geometry=intersection(area,buffer(p,1))
    const result=validate(q)
    if(!result.valid) result.reason.toUpperCase()
    const index=new STRtree([{shape:q,id:7}],{getGeometry:value=>value.shape})
    const id:number|undefined=index.nearest(q)?.item.id
    using prepared=prepare(q)
    if(id!==7 || row!==1 || other.size!==3 || !prepared.covers(fromWKT(toWKT(p)))) throw Error('Consumer mismatch')
    if(false) {
      // @ts-expect-error a record needs a geometry accessor
      new STRtree([{id:1}])
      // @ts-expect-error linework keeps collapsed components
      makeValid(area,{method:'linework',keepCollapsed:false})
      // @ts-expect-error style is checked
      buffer(q,1,{capStyle:'triangle'})
      // @ts-expect-error overlay can return lower-dimensional output
      const polygon:Polygon=intersection(area,area)
    }
  `,
  )
  writeFileSync(
    join(cwd, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        target: 'ES2022',
        types: [],
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        outDir: 'out',
      },
      include: ['*.ts'],
    }),
  )
  try {
    run(resolve('node_modules/.bin/tsc'), ['-p', 'tsconfig.json'])
  } catch (error) {
    console.error(error.stdout)
    throw error
  }
  run(process.execPath, ['out/usage.js'])
  assert.equal(run(process.execPath, ['out/typed.js']).trim(), 'A 36')
  assert.match(run(process.execPath, ['parcels.mjs']), /Total 28 m²\s+Nearest parcel B 1 m/)
  console.log(archive, entries.length, 'files, strict consumer and examples passed')
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
