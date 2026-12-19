import {spawn} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {lineWriter} from '../lib/diagnostics.js'

const max = 20 * 1024 * 1024
const n = 4800
const workers = 3
const [file,worker] = process.argv.slice(2)
if (file) {
  const write = lineWriter(file,max)
  const padding = '测'.repeat(500)
  for (let i=0;i<n;i++) write(JSON.stringify({worker,i,padding}) + '\n')
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'guard-rotation-test-'))
  const output = path.join(dir,'trace.jsonl')
  try {
    await Promise.all(Array.from({length: workers},(_,i)=>new Promise((resolve,reject)=>{
      const child = spawn(process.execPath,[fileURLToPath(import.meta.url),output,String(i)],{timeout:30000,stdio:'inherit'})
      child.once('error',reject)
      child.once('exit',code=>code===0 ? resolve() : reject(new Error('writer exit '+code)))
    })))
    const entries = new Set()
    for (const name of [output+'.1',output]) {
      const size = fs.statSync(name).size
      console.log(path.basename(name),size)
      assert.ok(size<=max)
      for (const line of fs.readFileSync(name,'utf8').trim().split('\n')) {
        const r = JSON.parse(line)
        entries.add(r.worker+':'+r.i)
      }
    }
    assert.equal(entries.size,n*workers)
    assert.equal(fs.existsSync(output+'.lock'),false)
    console.log(entries.size,'records complete')
  } finally {
    for (const f of [output,output+'.1']) fs.rmSync(f,{force:true})
    fs.rmdirSync(dir)
  }
}