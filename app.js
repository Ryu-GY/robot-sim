const W=900,H=540,R=15,START={x:80,y:440},GOAL={x:790,y:90,r:27};
const OB=[{x:275,y:300,w:135,h:115},{x:450,y:180,w:110,h:132},{x:610,y:325,w:140,h:100}];
const EXAMPLE='await robot.forward(130);\nawait robot.turn(-90);\nawait robot.forward(335);\nawait robot.turn(90);\nawait robot.forward(580);\n\nrobot.log("미션 경로 실행 완료");';
const $=id=>document.getElementById(id), cv=$("world"), c=cv.getContext("2d");
const s={x:START.x,y:START.y,a:0,trail:[{x:START.x,y:START.y}],scan:[],distance:0,time:0,hits:0,speed:1,running:false,reached:false,motion:null,worker:null,watchdog:null,last:0};
function resize(){const r=cv.getBoundingClientRect(),d=devicePixelRatio||1;cv.width=Math.round(r.width*d);cv.height=Math.round(r.height*d);c.setTransform(cv.width/W,0,0,cv.height/H,0,0);draw()}
function collide(x,y){if(x<R+8||x>W-R-8||y<R+8||y>H-R-8)return true;return OB.some(o=>{const a=Math.max(o.x,Math.min(x,o.x+o.w)),b=Math.max(o.y,Math.min(y,o.y+o.h));return (x-a)**2+(y-b)**2<R**2})}
function draw(){
 c.clearRect(0,0,W,H);c.fillStyle="#0c1518";c.fillRect(0,0,W,H);c.strokeStyle="#263b3830";c.lineWidth=1;
 for(let x=20;x<W;x+=40){c.beginPath();c.moveTo(x,0);c.lineTo(x,H);c.stroke()}for(let y=20;y<H;y+=40){c.beginPath();c.moveTo(0,y);c.lineTo(W,y);c.stroke()}
 c.strokeStyle="#80b2a433";c.setLineDash([3,6]);c.strokeRect(8,8,W-16,H-16);c.setLineDash([]);
 s.scan.forEach(q=>{const a=(s.a+q.a)*Math.PI/180;c.beginPath();c.moveTo(s.x,s.y);c.lineTo(s.x+Math.cos(a)*q.d,s.y+Math.sin(a)*q.d);c.strokeStyle="#72d9dd55";c.stroke()});
 if(s.trail.length>1){c.beginPath();c.moveTo(s.trail[0].x,s.trail[0].y);s.trail.slice(1).forEach(p=>c.lineTo(p.x,p.y));c.strokeStyle="#b8ef6880";c.setLineDash([4,5]);c.stroke();c.setLineDash([])}
 c.beginPath();c.arc(GOAL.x,GOAL.y,GOAL.r,0,Math.PI*2);c.fillStyle="#4aaeb01c";c.fill();c.strokeStyle="#72d9dd";c.stroke();c.beginPath();c.arc(GOAL.x,GOAL.y,5,0,Math.PI*2);c.fillStyle="#8ef0e0";c.fill();
 OB.forEach((o,i)=>{c.fillStyle="#263633";c.strokeStyle="#46605a";c.lineWidth=1;c.beginPath();c.roundRect(o.x,o.y,o.w,o.h,7);c.fill();c.stroke();c.fillStyle="#a7bfb899";c.font="8px monospace";c.fillText("WALL "+String.fromCharCode(65+i),o.x+9,o.y+15)});
 c.save();c.translate(s.x,s.y);c.rotate(s.a*Math.PI/180);c.beginPath();c.arc(0,0,R+5,0,Math.PI*2);c.fillStyle="#b8ef6818";c.fill();c.fillStyle="#b8ef68";c.beginPath();c.roundRect(-12,-9,24,18,5);c.fill();c.fillStyle="#efffd8";c.beginPath();c.arc(7,0,2,0,Math.PI*2);c.fill();c.restore();
 c.fillStyle="#8bc5c2";c.font="8px monospace";c.textAlign="center";c.fillText(s.reached?"TARGET REACHED":"GOAL",GOAL.x,GOAL.y+42);c.fillStyle="#b8ef68aa";c.textAlign="left";c.fillText("START",START.x,START.y+31)
}
function log(text,type=""){const out=$("output"),row=document.createElement("div"),t=document.createElement("time"),v=document.createElement("span"),d=new Date();row.className="log "+type;t.textContent=String(d.getMinutes()).padStart(2,"0")+":"+String(d.getSeconds()).padStart(2,"0");v.textContent=text;if(out.querySelector(".muted"))out.innerHTML="";row.append(t,v);out.append(row);out.scrollTop=out.scrollHeight}
function status(text,type=""){const el=$("status");el.className="state "+type;el.innerHTML="<i></i>"+text;$("editorStatus").textContent=type==="running"?"RUNNING":type==="error"?"ERROR":"READY"}
function metrics(){ $("distance").innerHTML=Math.round(s.distance)+' <small>px</small>';const m=Math.floor(s.time/60),sec=Math.floor(s.time%60),t=Math.floor(s.time%1*10);$("time").textContent=String(m).padStart(2,"0")+":"+String(sec).padStart(2,"0")+"."+t;$("collisions").innerHTML=s.hits+' <small>회</small>';$("progress").classList.toggle("done",s.reached)}
function lines(){const n=Math.max(1,$("code").value.split("\n").length);$("nums").innerHTML=Array.from({length:n},(_,i)=>"<span>"+(i+1)+"</span>").join("")}
function buttons(){$("run").disabled=s.running;$("stop").disabled=!s.running}
function finishMotion(value){const m=s.motion;s.motion=null;if(m)m.done(value||{ok:true})}
function scan(){const rays=[-72,-36,0,36,72].map(a=>{const q=(s.a+a)*Math.PI/180;let d=0;for(;d<250;d+=2)if(collide(s.x+Math.cos(q)*d,s.y+Math.sin(q)*d))break;return{a,d:Math.max(0,d-2)}});s.scan=rays;draw();const values=rays.map(q=>q.d);log("센서 스캔 · "+values.join(" / ")+" px");return values}
function command(msg){const reply=(result,error)=>s.worker&&s.worker.postMessage({type:"result",id:msg.id,result,error});const v=Number((msg.args||[])[0]);
 if(msg.name==="scan"){reply(scan());return}
 if(msg.name==="speed"){if(!Number.isFinite(v)||v<.25||v>2)throw Error("속도는 0.25부터 2 사이여야 합니다.");s.speed=v;$("speed").value=String(Math.max(.5,Math.min(2,v)));$("speedLabel").textContent=v.toFixed(1)+"x";reply(v);return}
 if(msg.name!=="forward"&&msg.name!=="turn")throw Error("알 수 없는 명령: "+msg.name);
 if(!Number.isFinite(v)||Math.abs(v)>(msg.name==="turn"?1440:3000))throw Error("명령 값이 허용 범위를 벗어났습니다.");
 if(s.motion)throw Error("동작이 이미 실행 중입니다.");if(!v){reply(true);return}
 s.motion={kind:msg.name==="turn"?"turn":"move",left:Math.abs(v),dir:Math.sign(v),done:r=>reply(r,r&&r.error)}
}
function onMessage(e){const m=e.data;if(m.type==="log"){log(m.message);return}if(m.type==="command"){try{command(m)}catch(err){s.worker&&s.worker.postMessage({type:"result",id:m.id,error:err.message})}return}if(m.type==="done"){finish("done");return}if(m.type==="error")finish("error",m.message)}
function finish(kind,error){clearTimeout(s.watchdog);if(s.worker)s.worker.terminate();s.worker=null;s.running=false;if(kind==="error"){status("오류 발생","error");log(error||"코드 실행 오류","error")}else{if(Math.hypot(s.x-GOAL.x,s.y-GOAL.y)<GOAL.r+R)s.reached=true;status(s.reached?"목표 도착":"실행 완료",s.reached?"ok":"");log(s.reached?"미션 성공 · 목표에 도착했습니다.":"코드 실행이 끝났습니다.",s.reached?"ok":"")}buttons();metrics()}
function stop(){clearTimeout(s.watchdog);if(s.worker)s.worker.terminate();s.worker=null;s.motion=null;s.running=false;status("중지됨");buttons();log("실행을 중지했습니다.","error")}
function run(){if(s.running)return;const source=$("code").value.trim();if(!source){log("실행할 코드를 입력해 주세요.","error");return}s.running=true;status("실행 중","running");buttons();log("코드 실행을 시작합니다.");try{s.worker=new Worker("./control-worker.js");s.worker.onmessage=onMessage;s.worker.onerror=e=>finish("error",e.message);s.worker.postMessage({type:"run",code:source});s.watchdog=setTimeout(()=>{if(s.running){stop();log("60초 제한으로 자동 중지했습니다.","error")}},60000)}catch(e){finish("error",e.message)}}
function reset(){if(s.running)stop();Object.assign(s,{x:START.x,y:START.y,a:0,trail:[{x:START.x,y:START.y}],scan:[],distance:0,time:0,hits:0,reached:false,motion:null});status("대기 중");metrics();draw();log("시뮬레이터를 초기화했습니다.")}
function tick(t){if(!s.last)s.last=t;const dt=Math.min((t-s.last)/1000,.05);s.last=t;if(s.running){s.time+=dt;const m=s.motion;if(m){if(m.kind==="move"){const d=Math.min(m.left,125*s.speed*dt),a=s.a*Math.PI/180,x=s.x+Math.cos(a)*d*m.dir,y=s.y+Math.sin(a)*d*m.dir;if(collide(x,y)){s.hits++;metrics();log("충돌 감지 · 이동 중단","error");finishMotion({error:"Collision detected."})}else{s.x=x;s.y=y;s.distance+=d;m.left-=d;const p=s.trail[s.trail.length-1];if(Math.hypot(p.x-x,p.y-y)>4)s.trail.push({x:x,y:y});if(m.left<=.01)finishMotion({ok:true})}}else{const d=Math.min(m.left,110*s.speed*dt);s.a=(s.a+d*m.dir+360)%360;m.left-=d;if(m.left<=.01)finishMotion({ok:true})}}
 if(!s.reached&&Math.hypot(s.x-GOAL.x,s.y-GOAL.y)<GOAL.r+R){s.reached=true;log("목표 지점에 도착했습니다.","ok")}metrics()}draw();requestAnimationFrame(tick)}
$("code").addEventListener("input",lines);$("code").addEventListener("scroll",()=>$("nums").scrollTop=$("code").scrollTop);$("code").addEventListener("keydown",e=>{if((e.ctrlKey||e.metaKey)&&e.key==="Enter"){e.preventDefault();run()}if(e.key==="Tab"){e.preventDefault();const a=e.target.selectionStart,b=e.target.selectionEnd;e.target.setRangeText("  ",a,b,"end");lines()}});
$("run").onclick=run;$("stop").onclick=stop;$("reset").onclick=reset;$("example").onclick=()=>{$("code").value=EXAMPLE;lines();log("예제 코드를 불러왔습니다.")};$("clear").onclick=()=>{$("output").innerHTML='<div class="log muted"><time>--:--</time><span>로그를 지웠습니다.</span></div>'};
$("speed").oninput=e=>{s.speed=Number(e.target.value);$("speedLabel").textContent=s.speed.toFixed(1)+"x"};window.addEventListener("resize",resize);lines();metrics();resize();requestAnimationFrame(tick);
