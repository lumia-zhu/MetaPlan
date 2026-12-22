// Some IDEs set this for their own child processes.
const { spawn } = require('node:child_process')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const child = spawn(require('electron'), ['.', ...process.argv.slice(2)], { env, stdio: 'inherit' })
child.on('exit', code => { process.exitCode = code ?? 1 })
