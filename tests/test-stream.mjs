// Fake-HID test: NKRO key capture + preview-stream frames + mode guard.
import { readFileSync } from 'node:fs';
import { EvoFoxRoninHID } from './testmod/protocol.js';
import { KEYBOARD_LAYOUT } from './testmod/config.js';

const factory = JSON.parse(readFileSync(new URL('../native/backups/factory-live.json', import.meta.url), 'utf8'));
const ser = (keys) => { const b = new Uint8Array(384); keys.forEach((k, i) => { b[i*3]=k[0]; b[i*3+1]=k[1]; b[i*3+2]=k[2]; }); return b; };
const factoryBytes = ser(factory);
const userBytes = [ser(factory), ser(factory)];
const basePayload = new Uint8Array(56);
basePayload[0]=0xaa; basePayload[1]=0x55; basePayload[4]=3;
basePayload[21]=0x0f; basePayload[22]=0x32; basePayload[23]=0x55; basePayload[24]=0x50; basePayload[26]=1;
const funcPayload = new Uint8Array(56); funcPayload[1]=8; funcPayload[2]=4; funcPayload[3]=3; funcPayload[4]=255;
const lightMatrix = Array.from({length:128}, (_,i) => i); // identity for test
const colorTable = new Uint8Array(384);

class FakeDevice {
  constructor() {
    this.vendorId=0x320f; this.productId=0x5055; this.productName='EvoFox Ronin TKL';
    this.opened=false; this.sent=[]; this.oninputreport=null;
    this.collections=[{usagePage:0xff1c, usage:0x0092, outputReports:[{reportId:4, items:[{reportCount:63}]}]}];
  }
  async open(){ this.opened=true; }
  async close(){ this.opened=false; }
  _payload(data){
    const cmd=data[2], len=data[3], off=data[4]|(data[5]<<8);
    switch(cmd){
      case 0x03: return basePayload;
      case 0x05: return funcPayload.subarray(0,len);
      case 0x07: return factoryBytes.subarray(off,off+len);
      case 0x08: return userBytes[data[1]||0].subarray(off,off+len);
      case 0x1b: return Uint8Array.from(lightMatrix).subarray(off,off+len);
      case 0x0a: return colorTable.subarray(off,off+len);
      case 0x0b: colorTable.set(data.subarray(7,7+len), off); return new Uint8Array(0);
      default: return new Uint8Array(0);
    }
  }
  async sendReport(reportId, data){
    const frame=Uint8Array.from(data); this.sent.push({reportId,data:frame});
    const payload=this._payload(frame);
    const resp=new Uint8Array(63); resp[0]=frame[0]; resp[2]=frame[2]; resp[3]=frame[3]; resp[6]=0; resp.set(payload,7);
    setTimeout(()=>{ if(this.oninputreport) this.oninputreport({reportId, data:new DataView(resp.buffer,resp.byteOffset,resp.byteLength)}); },0);
  }
  feedBoot(usages){
    const b = new Uint8Array(8);
    usages.slice(0, 6).forEach((u, i) => { b[2 + i] = u; });
    if (this.oninputreport) this.oninputreport({ reportId: 0, data: new DataView(b.buffer, b.byteOffset, b.byteLength) });
  }
  feedKeys(usages){
    const bytes=new Uint8Array(15);
    for(const u of usages){ const bit=u-4; bytes[bit>>3] |= 1 << (bit & 7); }
    if(this.oninputreport) this.oninputreport({reportId:1, data:new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)});
  }
}

let pass=0, fail=0;
const check=(n,c,x='')=>{ if(c){pass++;console.log('PASS',n);}else{fail++;console.log('FAIL',n,x);} };

const fake=new FakeDevice();
const drv=new EvoFoxRoninHID(()=>{});
const presses=[], releases=[];
drv.onKeyPress=u=>presses.push(u);
drv.onKeyRelease=u=>releases.push(u);
await drv.connect(fake);
check('connect fw 1.00', drv.firmwareVersion==='1.00', drv.firmwareVersion);

fake.feedBoot([26, 4]); // boot-protocol fallback (before any NKRO traffic)
check('boot capture press W A', presses.join(',')==='26,4', presses.join(','));
fake.feedBoot([]);
check('boot capture releases', releases.join(',')==='26,4', releases.join(','));
fake.feedKeys([26, 4]); // W + A via NKRO bitmap
check('key capture press W+A', presses.join(',')==='26,4,4,26', presses.join(',')); // bitmap order
fake.feedKeys([26]);
check('key capture release A only', releases.join(',')==='26,4,4', releases.join(','));
fake.feedKeys([]);
check('key capture release W', releases.join(',')==='26,4,4,26', releases.join(','));

// stream one red key: W (xavier layout index 55, code 26)
const wKey = KEYBOARD_LAYOUT.find(k=>k.code===26);
const slotW = factory.findIndex(k=>k[0]===32 && k[2]===26);
const sentBefore = fake.sent.length;
await drv.streamFrameFromSamples([{index:wKey.index, r:255, g:0, b:0, lit:1}]);
const streamFrames = fake.sent.slice(sentBefore);
const c0b = streamFrames.filter(f=>f.data[2]===0x0b);
const si = streamFrames.findIndex(f => f.data[2] === 1);
check('stream: start/stop phases around cmd0B', si > -1 && streamFrames[si].data[0] === 1 && streamFrames[si+1].data[2] === 0x0b && streamFrames[streamFrames.length-1].data[0] === 2 && streamFrames[streamFrames.length-1].data[2] === 2, streamFrames.map(f=>f.data[0]+'/'+f.data[2]).join(' '));
const table=new Uint8Array(384);
for(const f of c0b){ const off=f.data[4]|(f.data[5]<<8); table.set(f.data.subarray(7,7+f.data[3]), off); }
check('stream: W colour idx red clamped 247', table[slotW*3]===247 && table[slotW*3+1]===0 && table[slotW*3+2]===0, `slot=${slotW} rgb=${table[slotW*3]},${table[slotW*3+1]},${table[slotW*3+2]}`);

// preview-mode guard: no cmd06 emitted
const before6 = fake.sent.filter(f=>f.data[2]===6).length;
await drv.setLightMode({mode:903, brightness:5, speed:3, colorIndex:0});
check('guard: mode 903 writes nothing', fake.sent.filter(f=>f.data[2]===6).length===before6);

await drv.setLightMode({mode:29, brightness:5, speed:3, colorIndex:0});
check('guard: mode 29 (dead fw) writes nothing', fake.sent.filter(f=>f.data[2]===6).length===before6);

const beforeDir = fake.sent.filter(f=>f.data[2]===6).length;
await drv.setLightMode({mode:6, brightness:5, speed:3, direction:2, colorIndex:8, customColor:'#00ff80'});
const f6d = fake.sent.filter(f=>f.data[2]===6);
const lastDir = f6d[f6d.length-1].data;
check('direction+custom: dir byte + RGB', lastDir[7+4]===2 && lastDir[7+6]===0 && lastDir[7+7]===247 && lastDir[7+8]===128, `dir=${lastDir[11]} rgb=${lastDir[13]},${lastDir[14]},${lastDir[15]}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
