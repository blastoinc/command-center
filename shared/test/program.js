'use strict';
// Builds a tiny WASI program that prints fixed text and can then trap, to test the bridge.
const size=n=>{const out=[];do {const more=n>127;out.push(n%128+(more?128:0));n=Math.floor(n/128);} while(n);return out;};
const name=s=>[s.length,...Buffer.from(s)];
const section=(id,...bytes)=>[id,...size(bytes.length),...bytes];
const word=n=>[...new Uint8Array(new Uint32Array([n]).buffer)];
function printing(text,{trap=false}={}) {
  const data=[...word(16),...word(Buffer.byteLength(text)),...word(0),...word(0),...Buffer.from(text)];
  // fd_write(1, vectors at 0, one vector, count at 8)
  const body=[0,0x41,1,0x41,0,0x41,1,0x41,8,0x10,0,0x1a,...(trap?[0]:[]),0x0b];
  return new WebAssembly.Module(new Uint8Array([0,0x61,0x73,0x6d,1,0,0,0,
    ...section(1,2,0x60,4,0x7f,0x7f,0x7f,0x7f,1,0x7f,0x60,0,0),
    ...section(2,1,...name('wasi_snapshot_preview1'),...name('fd_write'),0,0),
    ...section(3,1,1),
    ...section(5,1,0,2),
    ...section(7,2,...name('memory'),2,0,...name('_start'),0,1),
    ...section(10,1,...size(body.length),...body),
    ...section(11,1,0,0x41,0,0x0b,...size(data.length),...data)]));
}
module.exports={printing};
