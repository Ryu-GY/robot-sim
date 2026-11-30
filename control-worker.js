let waiters=new Map(),next=1,active=false;
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
function ask(name,args){if(!active)return Promise.reject(Error("Execution stopped"));return new Promise((resolve,reject)=>{const id=next++;waiters.set(id,{resolve,reject});postMessage({type:"command",id,name,args})})}
function logArgs(args){postMessage({type:"log",message:args.map(v=>{if(typeof v==="string")return v;try{return JSON.stringify(v)}catch(_){return String(v)}}).join(" ")})}
onmessage=e=>{const m=e.data||{};if(m.type==="result"){const w=waiters.get(m.id);if(!w)return;waiters.delete(m.id);m.error?w.reject(Error(m.error)):w.resolve(m.result);return}if(m.type!=="run")return;
active=true;
const robot={forward:px=>ask("forward",[px]),turn:deg=>ask("turn",[deg]),scan:()=>ask("scan",[]),setSpeed:x=>ask("speed",[x]),wait:ms=>{const n=Math.max(0,Number(ms)||0);if(n>30000)return Promise.reject(Error("wait는 30000ms 이하로 설정해 주세요."));return new Promise(r=>setTimeout(r,n))},log:(...a)=>logArgs(a)};
const safeConsole={log:(...a)=>logArgs(a),info:(...a)=>logArgs(a),warn:(...a)=>logArgs(a),error:(...a)=>logArgs(a)};
try{Promise.resolve(new AsyncFunction("robot","console",m.code)(robot,safeConsole)).then(()=>{active=false;postMessage({type:"done"})}).catch(err=>{active=false;postMessage({type:"error",message:err&&err.message||String(err)})})}catch(err){active=false;postMessage({type:"error",message:err&&err.message||String(err)})}
};
