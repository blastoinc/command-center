// Implement the WASI Preview 1 imports used by generated programs. Never compile
// code from a request. `print` gets the text from each write and its size.
function wasi(program, values, variables, clock, print, more = {}) {
  const encoder = new TextEncoder()
  const args = ['blasto', ...values].map(s => encoder.encode(s + '\0'))
  const environment = variables.map(s => encoder.encode(s + '\0'))
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const exit = new Error('normal exit')
  let draws = 0
  const memory = () => new DataView(instance.exports.memory.buffer)
  const sizes = (items, count, size) => {
    memory().setUint32(count, items.length, true)
    memory().setUint32(size, items.reduce((n, s) => n + s.length, 0), true)
    return 0
  }
  const write = (items, pointers, offset) => {
    const view = memory()
    for (const item of items) {
      view.setUint32(pointers, offset, true)
      new Uint8Array(view.buffer, offset, item.length).set(item)
      pointers += 4
      offset += item.length
    }
    return 0
  }
  const instance = new WebAssembly.Instance(program, {
    wasi_snapshot_preview1: {
      args_sizes_get(count, size) { return sizes(args, count, size) },
      args_get(argv, offset) { return write(args, argv, offset) },
      environ_sizes_get(count, size) { return sizes(environment, count, size) },
      environ_get(pointers, offset) { return write(environment, pointers, offset) },
      clock_time_get(id, precision, result) {
        if (id !== 0 && id !== 1) return 28 // EINVAL
        const ms = clock ? clock[id] : id === 0 ? Date.now() : performance.now()
        memory().setBigUint64(result, BigInt(Math.floor(ms)) * 1000000n, true)
        return 0
      },
      // A request that starts again gets the same random bytes in the same order.
      random_get(offset, size) {
        const kept = clock?.random ?? []
        const bytes = kept[draws] ??= crypto.getRandomValues(new Uint8Array(size))
        draws += 1
        if (bytes.length !== size) return 28 // EINVAL
        new Uint8Array(memory().buffer, offset, size).set(bytes)
        return 0
      },
      fd_write(fd, vectors, count, written) {
        if (fd !== 1) return 8 // EBADF
        const view = memory()
        let total = 0
        for (let i = 0; i < count; i++) {
          const ptr = view.getUint32(vectors + 8 * i, true)
          const size = view.getUint32(vectors + 8 * i + 4, true)
          print(decoder.decode(new Uint8Array(view.buffer, ptr, size), { stream: true }), size)
          total += size
        }
        view.setUint32(written, total, true)
        return 0
      },
      proc_exit(code) {
        if (code === 0) throw exit
        throw new Error('WASI command failed')
      },
      ...more,
    },
  })
  const finish = () => print(decoder.decode(), 0)
  return { instance, exit, finish, memory }
}

// Give each invocation fresh memory, argv and stdout. Return everything it prints.
function capture(program, values, maxBytes = Infinity, variables = [], clock = null, more = {}) {
  let output = ''
  let remaining = maxBytes + 1 // Include the final newline from println!
  const { instance, exit, finish } = wasi(program, values, variables, clock, (text, size) => {
    if (size > remaining) throw new RangeError(`Blasto output exceeds ${maxBytes} bytes`)
    remaining -= size
    output += text
  }, more)
  try {
    instance.exports._start()
  } catch (error) {
    if (error !== exit) {
      error.printed = output
      throw error
    }
  }
  finish()
  return output
}

// Return the text without the last line break.
function invoke(program, values, maxBytes, variables, clock) {
  const output = capture(program, values, maxBytes, variables, clock)
  if (!output && clock) return '' // A program with its own main may print nothing.
  if (!output.endsWith('\n')) throw new Error('Missing output')
  return output.slice(0, -1)
}

// Send one message through a mail server. The program already checked and wrote
// the message. Reasons never repeat an address, a password or a server's text.
async function host_smtp(request, env) {
  let open
  let timer
  let sent = false
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject('the mail server took too long to answer. The message may still have been sent'), 30000)
  })
  // A string is a fixed reason. Anything else could hold private details.
  try {
    const work = smtpRun(request, env, socket => { open = socket }, () => { sent = true })
    return '=' + await Promise.race([work, late])
  } catch (error) {
    if (typeof error === 'string') return '!' + error
    return sent
      ? '!the mail server did not confirm the message. It may still have been sent'
      : '!could not connect to the mail server'
  } finally {
    clearTimeout(timer)
    try { open?.close()?.catch(() => {}) } catch {}
  }
}

async function smtpRun(request, env, opened, sending) {
  const { sign, relay, startTls } = request
  // A connected account brings its own token and address.
  const byToken = Boolean(sign.token || request.token)
  const [url, user, password] = [
    [sign.url, request.url], [sign.user, request.user], [sign.token, request.token || request.password],
  ].map(([given, name]) => {
    if (given) return given
    // Nobody signs in to a relay.
    if (relay && name !== request.url) return ''
    const value = env?.[name]
    if (typeof value !== 'string' || !value) throw `missing environment variable ${name}`
    return value
  })
  const from = request.from || user
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/i.test(from) || from.length > 254) {
    throw 'add from to the message, since the user name is not an address'
  }
  const { hostname, port, secure } = smtpPlace(url, request.url)
  const local = ['127.0.0.1', '::1', 'localhost'].includes(hostname)
  if (port === 25 && !local && !blastoOwnConnect()) throw 'a Worker cannot use port 25. Use port 465 or 587'

  const connect = await blastoConnect()
  let socket = connect({ hostname, port }, { secureTransport: secure ? 'on' : 'starttls', allowHalfOpen: false })
  opened(socket)
  let line = smtpLine(socket)
  if ((await line.read()).code !== 220) throw 'the mail server is not ready'
  let offers = await line.hello()
  // Send to a relay as the address says. A private server often has a
  // certificate that nobody can check. startTls asks for one that Blasto can.
  if (!secure && (!relay || startTls)) {
    if (offers.includes('STARTTLS')) {
      // Anything sent before the safe connection could be forged.
      if ((await line.ask('STARTTLS\r\n')).code !== 220 || line.held()) {
        throw 'could not make a safe connection to the mail server'
      }
      line.release()
      socket = socket.startTls()
      opened(socket)
      line = smtpLine(socket)
      offers = await line.hello()
    } else if (!local || startTls) {
      throw 'the mail server does not offer a safe connection, so nothing was sent'
    }
  }

  const ways = offers.find(offer => offer.startsWith('AUTH '))?.split(' ') ?? []
  let code = 235
  if (relay) {
    // The server trusts this computer.
  } else if (byToken) {
    if (!ways.includes('XOAUTH2')) throw 'the mail server does not accept an access token'
    const proof = smtpBase64(`user=${user}\x01auth=Bearer ${password}\x01\x01`);
    ({ code } = await line.ask(`AUTH XOAUTH2 ${proof}\r\n`))
    // The server explains a refusal and wants an empty answer.
    if (code === 334) ({ code } = await line.ask('\r\n'))
  } else if (ways.includes('PLAIN')) {
    ({ code } = await line.ask(`AUTH PLAIN ${smtpBase64(`\0${user}\0${password}`)}\r\n`))
  } else if (ways.includes('LOGIN')) {
    ({ code } = await line.ask('AUTH LOGIN\r\n'))
    for (const text of [user, password]) {
      if (code === 334) ({ code } = await line.ask(smtpBase64(text) + '\r\n'))
    }
  } else if (!local) {
    throw 'the mail server does not accept a user name and password'
  }
  if (code !== 235) throw `the mail server refused the user name or ${byToken ? 'access token' : 'password'}`

  const step = async (text, what, ...right) => {
    const { code } = await line.ask(text)
    if (!right.includes(code)) throw `the mail server refused ${what} with code ${code}`
  }
  await step(`MAIL FROM:<${from}>\r\n`, 'the sender', 250)
  // Send to everyone or to nobody.
  for (const to of request.to) await step(`RCPT TO:<${to}>\r\n`, 'a recipient', 250, 251)
  await step('DATA\r\n', 'the message', 354)
  sending()
  const date = new Date().toUTCString().replace('GMT', '+0000')
  const id = `${crypto.randomUUID()}@${from.split('@')[1]}`
  const sender = request.from ? '' : `From: ${from}\r\n`
  await step(`Date: ${date}\r\nMessage-ID: <${id}>\r\n${sender}${request.mail}.\r\n`, 'the message', 250)
  await line.write('QUIT\r\n').catch(() => {})
  return 'OK'
}

// Read smtps://host, smtp://host:587 or host:587. Port 465 is encrypted from
// the start.
function smtpPlace(url, name) {
  const parts = /^(?:(smtps?):\/\/)?(?:\[([0-9a-f:.]+)\]|([a-z0-9.-]+))(?::(\d{1,5}))?\/*$/i.exec(url.trim())
  const port = Number(parts?.[4] ?? (parts?.[1] === 'smtps' ? 465 : 587))
  if (!parts || port < 1 || port > 65535) {
    throw `write ${name} as smtps://mail.example.com or smtp://mail.example.com:587`
  }
  return { hostname: parts[2] ?? parts[3], port, secure: parts[1] === 'smtps' || port === 465 }
}

function smtpBase64(text) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)))
}

function smtpLine(socket) {
  // A failed connection also rejects these. The read below reports it.
  socket.opened?.catch(() => {})
  socket.closed?.catch(() => {})
  const reader = socket.readable.getReader()
  const writer = socket.writable.getWriter()
  reader.closed.catch(() => {})
  writer.closed.catch(() => {})
  const decoder = new TextDecoder()
  let held = ''
  const line = {
    held: () => held,
    write: text => writer.write(new TextEncoder().encode(text)),
    async read() {
      const lines = []
      for (;;) {
        for (let end; (end = held.indexOf('\n')) !== -1;) {
          const text = held.slice(0, end).trimEnd()
          held = held.slice(end + 1)
          const parts = /^(\d{3})(?:([ -])(.*))?$/.exec(text)
          if (!parts) throw 'the address did not answer like a mail server'
          lines.push(parts[3] ?? '')
          if (parts[2] !== '-') return { code: Number(parts[1]), lines }
        }
        const { value, done } = await reader.read()
        if (done || held.length + lines.length > 65536) throw new Error('closed')
        held += decoder.decode(value, { stream: true })
      }
    },
    async ask(text) {
      await line.write(text)
      return line.read()
    },
    async hello() {
      const { code, lines } = await line.ask('EHLO blasto.invalid\r\n')
      if (code !== 250) throw 'the address did not answer like a mail server'
      return lines.map(text => text.toUpperCase())
    },
    release() {
      reader.releaseLock()
      writer.releaseLock()
    },
  }
  return line
}

// Only Workers have this module, so load it when a program opens a connection.
let blastoOwn = null
const blastoOwnConnect = () => blastoOwn !== null
async function blastoConnect() {
  return blastoOwn ?? (await import('cloudflare:sockets')).connect
}

// A server outside Cloudflare brings its own way to open a connection. Pass
// connect from node.mjs once, before the first run.
export function useConnect(connect) {
  blastoOwn = connect
}
const hosts = { smtp: host_smtp }
const maxCalls = 20
const maxVisitCalls = 1000 // For one visitor who stays for a while.
const maxParts = 10000 // Parts of open replies, which are not new calls.
const maxRequest = 33554432 // Room for one upload on top of the printed text.

// Run the program and return what it printed. A call can only name the
// variables and bindings in env.
export async function run(program, args, env = {}, options = {}) {
  let output = ''
  await start(program, args, env, options, text => { output += text })
  return output.endsWith('\n') ? output.slice(0, -1) : output
}

// Send each line as soon as the program prints it.
export function stream(program, args, env = {}, options = {}) {
  const encoder = new TextEncoder()
  let stopped = false
  const run = { open: new Map() }
  // When the visitor leaves, stop at the next line or call. Some runtimes only
  // notice after one more line.
  const check = () => { if (stopped) throw new Error('The visitor left') }
  return new ReadableStream({
    start(controller) {
      const send = text => {
        check()
        controller.enqueue(encoder.encode(text))
      }
      start(program, args, env, options, send, check, run).then(
        () => stopped || controller.close(),
        error => stopped || controller.error(error),
      )
    },
    // Stop paying for a reply that nobody reads.
    cancel() {
      stopped = true
      closeAll(run)
    },
  })
}

function closeAll({ open }) {
  for (const reply of open.values()) reply.close()
}

function canPause() {
  return typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function'
}

async function start(program, args, env, { maxBytes = 4194304 }, print, check = () => {}, run = { open: new Map() }) {
  if (args.some(arg => arg.includes('\0'))) throw new Error('Invalid program input')
  const encoder = new TextEncoder()
  let size = 0
  let calls = 0
  let parts = 0
  const pause = canPause()
  // A visitor can stay all day if nothing has to be kept for a new start.
  const patient = run.visit && pause
  const send = text => {
    size += encoder.encode(text).length
    if (size > maxBytes + 1) throw new RangeError(`Blasto output exceeds ${maxBytes} bytes`)
    if (text) print(text)
  }
  const answer = async text => {
    check()
    const request = JSON.parse(text)
    // Reading on is not a new call to a service.
    if (request.shape === 'next' || request.shape === 'close') {
      if (parts++ === maxParts && !patient) throw new Error('Too many parts of a reply')
    } else if (calls++ === (patient ? maxVisitCalls : maxCalls)) throw new Error('Too many outside calls')
    const reply = await hosts[request.module](request, env, run)
    check()
    return reply.includes('\0') ? '!the reply is not text' : reply
  }
  try {
    await (pause ? paused : restarted)(program, args, maxBytes, send, answer)
  } finally {
    closeAll(run)
  }
}

// Pause the program at each call and continue with the reply. It writes a
// request after a random mark that it never sees as text, then reads stdin.
async function paused(program, args, maxBytes, send, answer) {
  const mark = crypto.randomUUID()
  const encoder = new TextEncoder()
  let line = ''
  let request = null
  let input = new Uint8Array(0)
  const print = text => {
    const lines = (line + text).split('\n')
    line = lines.pop()
    if (line.length > maxBytes + maxRequest) throw new RangeError(`Blasto output exceeds ${maxBytes} bytes`)
    let ready = ''
    for (const item of lines) {
      // A Rust block can print text without a line break before a call.
      const at = item.indexOf(mark)
      ready += at === -1 ? item + '\n' : item.slice(0, at)
      if (at !== -1) request = item.slice(at + mark.length)
    }
    send(ready)
  }
  const { instance, exit, finish, memory } = wasi(program, args, [`BLASTO_HOST=${mark}`, 'BLASTO_PAUSE=1'], null, print, {
    fd_read: new WebAssembly.Suspending(async (fd, vectors, count, read) => {
      if (fd !== 0) return 8 // EBADF
      if (!input.length && request !== null) {
        const reply = encoder.encode(await answer(request))
        request = null
        const length = encoder.encode(`${reply.length}\n`)
        input = new Uint8Array(length.length + reply.length)
        input.set(length)
        input.set(reply, length.length)
      }
      const view = memory()
      let total = 0
      for (let i = 0; i < count; i++) {
        const part = input.subarray(0, view.getUint32(vectors + 8 * i + 4, true))
        new Uint8Array(view.buffer, view.getUint32(vectors + 8 * i, true), part.length).set(part)
        input = input.subarray(part.length)
        total += part.length
      }
      view.setUint32(read, total, true)
      return 0
    }),
  })
  try {
    await WebAssembly.promising(instance.exports._start)()
  } catch (error) {
    if (error !== exit) throw error
  }
  finish()
  send(line)
}

// Older runtimes cannot pause. Start the program again for each reply, with
// the same inputs, time and random bytes, and skip the text that already went out.
async function restarted(program, args, maxBytes, send, answer) {
  const mark = crypto.randomUUID()
  const clock = Object.assign([Date.now(), performance.now()], { random: [] })
  const variables = [`BLASTO_HOST=${mark}`]
  let sent = 0
  for (let calls = 0; ; calls++) {
    let output
    try {
      output = capture(program, args, maxBytes + maxRequest, variables, clock, { fd_read: () => 8 })
    } catch (error) {
      // What a program prints before it fails still counts.
      if (error.printed) send(error.printed.slice(sent))
      throw error
    }
    const at = output.indexOf(mark)
    if (at === -1) return send(output.slice(sent))
    send(output.slice(sent, at))
    sent = at
    // A variable ends at the first NUL, so never pass on part of a reply.
    variables.push(`BLASTO_HOST_${calls}=${await answer(output.slice(at + mark.length))}`)
  }
}
