const W=900,H=540,R=15,START={x:100,y:460},GOAL={x:780,y:100,r:27};
const OB=[{x:275,y:300,w:135,h:115},{x:450,y:180,w:110,h:132},{x:610,y:325,w:140,h:100}];
const EXAMPLES={
 python:'robot.forward(130)\nrobot.turn(-90)\nrobot.forward(335)\nrobot.turn(90)\nrobot.forward(580)\nprint("미션 경로 실행 완료")',
 ros2:"import math\nimport rclpy\nfrom rclpy.node import Node\nfrom geometry_msgs.msg import Twist\nfrom sensor_msgs.msg import LaserScan\nfrom nav_msgs.msg import Odometry\n\nGOAL = (780, 440)  # /odom 좌표 (y축이 위쪽)\n\n\nclass Navigator(Node):\n    def __init__(self):\n        super().__init__(\"navigator\")\n        self.cmd_pub = self.create_publisher(Twist, \"/cmd_vel\", 10)\n        self.create_subscription(LaserScan, \"/scan\", self.on_scan, 10)\n        self.create_subscription(Odometry, \"/odom\", self.on_odom, 10)\n        self.create_timer(0.1, self.control)\n        self.ranges = [248] * 5\n        self.x, self.y, self.yaw = 100.0, 80.0, 0.0\n\n    def on_scan(self, msg):\n        self.ranges = msg.ranges  # [오른쪽, 오른쪽 앞, 앞, 왼쪽 앞, 왼쪽]\n\n    def on_odom(self, msg):\n        p = msg.pose.pose.position\n        q = msg.pose.pose.orientation\n        self.x, self.y = p.x, p.y\n        self.yaw = 2 * math.atan2(q.z, q.w)\n\n    def control(self):\n        cmd = Twist()\n        front = min(self.ranges[1:4])\n        if front < 45:\n            cmd.angular.z = 1.5  # 앞이 막히면 왼쪽으로 돌기\n        else:\n            target = math.atan2(GOAL[1] - self.y, GOAL[0] - self.x)\n            error = math.atan2(math.sin(target - self.yaw), math.cos(target - self.yaw))\n            cmd.angular.z = max(-1.5, min(1.5, 2.0 * error))\n            cmd.linear.x = 110.0 if abs(error) < 0.6 else 30.0\n        self.cmd_pub.publish(cmd)\n\n\ndef main():\n    rclpy.init()\n    node = Navigator()\n    rclpy.spin(node)\n    node.destroy_node()\n    rclpy.shutdown()\n\n\nmain()"
};
const API_ROWS={
 python:[["robot.forward(px)","앞으로 / 뒤로 이동"],["robot.turn(deg)","제자리 회전 (+오른쪽)"],["robot.scan()","왼쪽~오른쪽 거리 5개"],["robot.wait(ms)","잠시 대기"],["robot.setSpeed(x)","속도 0.25–2x"],["robot.at_goal()","목표 도착 여부"]],
 ros2:[["create_publisher(Twist, \"/cmd_vel\", 10)","속도 퍼블리셔"],["Twist().linear.x / angular.z","직진 px/s · 회전 rad/s (+왼쪽)"],["create_subscription(LaserScan, \"/scan\", cb, 10)","거리 5개 (우→좌)"],["create_subscription(Odometry, \"/odom\", cb, 10)","위치·방향 (y축 위쪽)"],["create_timer(0.1, cb)","주기 콜백"],["rclpy.spin(node)","노드 실행"]],
 blocks:[["이동 블록 · 거리(px)","앞 / 뒤로 이동"],["회전 블록 · 각도(deg)","왼쪽 / 오른쪽 회전"],["만약 블록 · 센서 거리","가까우면 안쪽 블록 실행"],["대기 블록 · 시간(초)","잠시 대기"],["속도 블록 · 배율(x)","속도 0.25–2x"],["반복 블록 · 끝까지","묶은 블록 반복"]]
};
const LANGUAGE_INFO={python:{file:"mission.py",label:"Python"},ros2:{file:"robot_node.py",label:"ROS 2"},blocks:{file:"mission.blocks",label:"블록 코딩"}};
const LANGUAGE_LABELS={...Object.fromEntries(Object.entries(LANGUAGE_INFO).map(([key,value])=>[key,value.label])),java:"Java",javascript:"JavaScript"};
const PALETTES={
 midnight:{scene:"#09070e",grid:"#261c2d",boundary:"#b69ad644",sensor:"#54d8e866",trail:"#bba2d9a0",goalFill:"#dfc69e20",goal:"#dfc69e",goalCore:"#f5e4c4",wall:"#17131f",wallStroke:"#54465f",wallTop:"#35283f",wallSide:"#0d0a12",wallSeam:"#b69ad622",wallHighlight:"#d8c5e044",wallShadow:"#00000066",wallLabel:"#c9bfd1",robotGlow:"#a78bc82a",robot:"#a78bc8",robotEye:"#f5eff8",goalLabel:"#d7b28e",startLabel:"#d7b28e"},
 neon:{scene:"#f1eaf5",grid:"#d5c6df",boundary:"#9b6bb866",sensor:"#216f8270",trail:"#9b6db8a0",goalFill:"#76558f1c",goal:"#76558f",goalCore:"#54d9ee",wall:"#fffdf9",wallStroke:"#b9a9c2",wallTop:"#eee4f3",wallSide:"#b7a5c2",wallSeam:"#76558f22",wallHighlight:"#ffffff",wallShadow:"#58426a33",wallLabel:"#65526f",robotGlow:"#76558f25",robot:"#76558f",robotEye:"#fffdf9",goalLabel:"#675476",startLabel:"#9b6089"}
};const $=id=>document.getElementById(id), cv=$("world"), c=cv.getContext("2d");
const s={x:START.x,y:START.y,a:0,trail:[{x:START.x,y:START.y}],scan:[],distance:0,time:0,scoredTime:0,walkTime:0,motionAge:0,motionStartPose:null,walkBlendFrom:null,walkBlendAge:0,hits:0,driveContact:false,speed:1,running:false,reached:false,motion:null,worker:null,watchdog:null,last:0};
// Driving-robot images load the first time the simulator opens; the concept art is only a fallback.
const robotConcept=new Image();
const robotSprites=new Image();
const batteryGoal=new Image();
robotSprites.onerror=()=>{if(!robotConcept.src)robotConcept.src="./assets/tin-can-robot-concept.webp"};
[robotSprites,batteryGoal,robotConcept].forEach(img=>img.addEventListener("load",()=>draw()));
function loadDriveImages(){if(robotSprites.src)return;robotSprites.src="./assets/robot-walk-cycle.webp";batteryGoal.src="./assets/battery-goal.webp"}
const ROBOT_DIRECTION_ROWS=[3,0,2,1];
// The line tracer and maze labs draw the same walking robot. angle: degrees clockwise, 0 = right.
window.RobotSprite={
 load:loadDriveImages,
 draw(ctx,x,y,angle,moving,time,scale=1){
  if(!(robotSprites.complete&&robotSprites.naturalWidth))return false;
  const column=moving?1+Math.floor(time*8)%4:0,direction=((angle%360)+360)%360/90,sector=Math.floor(direction)%4,mix=direction-Math.floor(direction);
  const cellWidth=robotSprites.naturalWidth/5,cellHeight=robotSprites.naturalHeight/4;
  const drawRow=(row,alpha)=>{if(alpha<=0)return;ctx.save();ctx.globalAlpha*=alpha;ctx.drawImage(robotSprites,column*cellWidth,row*cellHeight,cellWidth,cellHeight,x-27*scale,y-31*scale,54*scale,62*scale);ctx.restore()};
  drawRow(ROBOT_DIRECTION_ROWS[sector],1-mix);
  drawRow(ROBOT_DIRECTION_ROWS[(sector+1)%4],mix);
  return true;
 }
};
function walkColumn(){return 1+Math.floor(s.walkTime*8)%4}
function drawRobotFrame(angle,column,opacity){
 if(opacity<=0)return;
 const direction=((angle%360)+360)%360/90,sector=Math.floor(direction),mix=direction-sector;
 const cellWidth=robotSprites.naturalWidth/5,cellHeight=robotSprites.naturalHeight/4;
 function drawRow(row,alpha){if(alpha<=0)return;c.save();c.globalAlpha*=alpha;c.drawImage(robotSprites,column*cellWidth,row*cellHeight,cellWidth,cellHeight,-27,-31,54,62);c.restore()}
 drawRow(ROBOT_DIRECTION_ROWS[sector],opacity*(1-mix));
 drawRow(ROBOT_DIRECTION_ROWS[(sector+1)%4],opacity*mix);
}
function resize(){const r=cv.getBoundingClientRect(),d=devicePixelRatio||1;cv.width=Math.round(r.width*d);cv.height=Math.round(r.height*d);c.setTransform(cv.width/W,0,0,cv.height/H,0,0);draw()}
function collide(x,y){if(x<R+8||x>W-R-8||y<R+8||y>H-R-8)return true;return OB.some(o=>{const a=Math.max(o.x,Math.min(x,o.x+o.w)),b=Math.max(o.y,Math.min(y,o.y+o.h));return (x-a)**2+(y-b)**2<R**2})}
function randomizeWalls(){
 const placed=[],safePoints=[{x:START.x,y:START.y,r:75},{x:GOAL.x,y:GOAL.y,r:GOAL.r+45},{x:s.x,y:s.y,r:R+45}];
 for(const wall of OB){
  let candidate=null;
  for(let attempt=0;attempt<2400&&!candidate;attempt++){
   const x=55+Math.random()*(W-wall.w-110),y=45+Math.random()*(H-wall.h-90),next={x,y,w:wall.w,h:wall.h};
   const clearOfPoints=safePoints.every(point=>{const px=Math.max(x,Math.min(point.x,x+wall.w)),py=Math.max(y,Math.min(point.y,y+wall.h));return Math.hypot(point.x-px,point.y-py)>=point.r});
   const clearOfWalls=placed.every(other=>x+wall.w+38<=other.x||other.x+other.w+38<=x||y+wall.h+38<=other.y||other.y+other.h+38<=y);
   if(clearOfPoints&&clearOfWalls)candidate=next;
  }
  if(!candidate){const fallback=[{x:150,y:90},{x:370,y:205},{x:610,y:340}][placed.length];candidate={...fallback,w:wall.w,h:wall.h}}
  wall.x=candidate.x;wall.y=candidate.y;placed.push(candidate);
 }
 s.scan=[];draw();
}
function draw(){
 const p=PALETTES[document.documentElement.dataset.theme==="neon"?"neon":"midnight"];
 c.clearRect(0,0,W,H);c.fillStyle=p.scene;c.fillRect(0,0,W,H);c.strokeStyle=p.grid;c.lineWidth=1;
 for(let x=50;x<W;x+=50){c.beginPath();c.moveTo(x,0);c.lineTo(x,H);c.stroke()}for(let y=50;y<H;y+=50){c.beginPath();c.moveTo(0,y);c.lineTo(W,y);c.stroke()}
 c.strokeStyle=p.boundary;c.setLineDash([3,6]);c.strokeRect(8,8,W-16,H-16);c.setLineDash([]);
 s.scan.forEach(q=>{const a=(s.a+q.a)*Math.PI/180;c.beginPath();c.moveTo(s.x,s.y);c.lineTo(s.x+Math.cos(a)*q.d,s.y+Math.sin(a)*q.d);c.strokeStyle=p.sensor;c.stroke()});
 if(s.trail.length>1){c.beginPath();c.moveTo(s.trail[0].x,s.trail[0].y);s.trail.slice(1).forEach(q=>c.lineTo(q.x,q.y));c.strokeStyle=p.trail;c.setLineDash([4,5]);c.stroke();c.setLineDash([])}
 if(batteryGoal.complete&&batteryGoal.naturalWidth){const pulse=1+Math.sin(performance.now()/650)*.025;c.drawImage(batteryGoal,GOAL.x-23*pulse,GOAL.y-32*pulse,46*pulse,64*pulse)}
 OB.forEach(o=>{
  const d=9,x=o.x,y=o.y,w=o.w,h=o.h;
  c.save();c.shadowColor=p.wallShadow;c.shadowBlur=13;c.shadowOffsetX=3;c.shadowOffsetY=8;
  c.beginPath();c.moveTo(x,y);c.lineTo(x+w,y);c.lineTo(x+w+d,y-d);c.lineTo(x+d,y-d);c.closePath();c.fillStyle=p.wallTop;c.fill();
  c.beginPath();c.moveTo(x+w,y);c.lineTo(x+w+d,y-d);c.lineTo(x+w+d,y+h-d);c.lineTo(x+w,y+h);c.closePath();c.fillStyle=p.wallSide;c.fill();
  c.shadowColor="transparent";c.shadowBlur=0;c.shadowOffsetX=0;c.shadowOffsetY=0;
  const face=c.createLinearGradient(x,y,x+w,y+h);face.addColorStop(0,p.wallTop);face.addColorStop(.22,p.wall);face.addColorStop(1,p.wall);
  c.beginPath();c.rect(x,y,w,h);c.fillStyle=face;c.fill();c.strokeStyle=p.wallStroke;c.lineWidth=1.2;c.stroke();
  c.strokeStyle=p.wallHighlight;c.lineWidth=1;c.beginPath();c.moveTo(x+1,y+1);c.lineTo(x+w-1,y+1);c.moveTo(x+w-1,y+1);c.lineTo(x+w-1,y+h-1);c.stroke();
  const rows=Math.max(2,Math.round(h/28)),rowH=h/rows;c.strokeStyle=p.wallSeam;c.lineWidth=1;
  for(let row=1;row<rows;row++){const yy=y+row*rowH;c.beginPath();c.moveTo(x+1,yy);c.lineTo(x+w-1,yy);c.stroke()}
  for(let row=0;row<rows;row++){const yy=y+row*rowH,offset=row%2?w*.32:w*.68;c.beginPath();c.moveTo(x+offset,yy+1);c.lineTo(x+offset,Math.min(y+h,yy+rowH)-1);c.stroke()}
  c.restore();
 });
 c.save();c.translate(s.x,s.y);
 if(robotSprites.complete&&robotSprites.naturalWidth){
  if(s.motion){
   const blend=Math.min(1,s.motionAge/.14),from=s.motionStartPose||{angle:s.a,column:0};
   drawRobotFrame(from.angle,from.column,1-blend);
   drawRobotFrame(s.a,walkColumn(),blend);
  }else if(s.walkBlendFrom&&s.walkBlendAge<.14){
   const blend=Math.min(1,s.walkBlendAge/.14);
   drawRobotFrame(s.walkBlendFrom.angle,s.walkBlendFrom.column,1-blend);
   drawRobotFrame(s.a,0,blend);
  }else drawRobotFrame(s.a,0,1);
 }else if(robotConcept.complete&&robotConcept.naturalWidth){
  c.drawImage(robotConcept,-18,-28,36,56);
 }else{
  c.beginPath();c.roundRect(-12,-15,24,30,7);c.fillStyle=p.robot;c.fill();c.fillStyle=p.robotEye;c.beginPath();c.arc(-4,-2,1.8,0,Math.PI*2);c.arc(4,-2,1.8,0,Math.PI*2);c.fill();
 }
 c.restore();
 c.fillStyle=p.goalLabel;c.font="8px monospace";c.textAlign="center";c.fillText(s.reached?"TARGET REACHED":"GOAL",GOAL.x,GOAL.y+42);c.fillStyle=p.startLabel;c.textAlign="left";c.fillText("START",START.x,START.y+31)
}function log(text,type=""){const out=$("output"),row=document.createElement("div"),t=document.createElement("time"),v=document.createElement("span"),d=new Date();row.className="log "+type;t.textContent=String(d.getMinutes()).padStart(2,"0")+":"+String(d.getSeconds()).padStart(2,"0");v.textContent=text;if(out.querySelector(".muted"))out.innerHTML="";row.append(t,v);out.append(row);out.scrollTop=out.scrollHeight}
function status(text,type=""){const el=$("status");el.className="state "+type;el.innerHTML="<i></i>"+text;$("editorStatus").textContent=type==="running"?"RUNNING":type==="error"?"ERROR":"READY"}
function metrics(){ $("distance").innerHTML=Math.round(s.distance)+' <small>px</small>';const m=Math.floor(s.time/60),sec=Math.floor(s.time%60),t=Math.floor(s.time%1*10);$("time").textContent=String(m).padStart(2,"0")+":"+String(sec).padStart(2,"0")+"."+t;$("collisions").innerHTML=s.hits+' <small>회</small>';$("progress").classList.toggle("done",s.reached)}
function lines(){const n=Math.max(1,$("code").value.split("\n").length);$("nums").innerHTML=Array.from({length:n},(_,i)=>"<span>"+(i+1)+"</span>").join("")}
function buttons(){$("run").disabled=s.running;$("stop").disabled=!s.running}
function finishMotion(value){const m=s.motion;if(m&&m.kind==="drive"){s.motion=null;m.done(value||{ok:true});return}if(m){s.walkBlendFrom={angle:s.a,column:walkColumn()};s.walkBlendAge=0}s.motion=null;s.walkTime=0;s.motionAge=0;s.motionStartPose=null;if(m)m.done(value||{ok:true})}
function scan(quiet){const rays=[-72,-36,0,36,72].map(a=>{const q=(s.a+a)*Math.PI/180;let d=0;for(;d<250;d+=2)if(collide(s.x+Math.cos(q)*d,s.y+Math.sin(q)*d))break;return{a,d:Math.max(0,d-2)}});s.scan=rays;draw();const values=rays.map(q=>q.d);if(!quiet)log("센서 스캔 · "+values.join(" / ")+" px");return values}
function command(msg){const reply=(result,error)=>s.worker&&s.worker.postMessage({type:"result",id:msg.id,result,error});const v=Number((msg.args||[])[0]);
 if(msg.name==="scan"){reply(scan(Boolean((msg.args||[])[0])));return}
 if(msg.name==="goal"){reply(Math.hypot(s.x-GOAL.x,s.y-GOAL.y)<GOAL.r+R);return}
 if(msg.name==="speed"){if(!Number.isFinite(v)||v<.25||v>2)throw Error("속도는 0.25부터 2 사이여야 합니다.");s.speed=v;$("speed").value=String(Math.max(.5,Math.min(2,v)));$("speedLabel").textContent=v.toFixed(1)+"x";reply(v);return}
 if(msg.name==="pose"){reply({x:s.x,y:s.y,a:s.a});return}
 if(msg.name==="drive"){const[dv,dw,dd]=(msg.args||[]).map(Number);if(![dv,dw,dd].every(Number.isFinite))throw Error("cmd_vel 값이 숫자가 아닙니다.");if(s.motion)throw Error("동작이 이미 실행 중입니다.");const lv=Math.max(-150,Math.min(150,dv)),aw=Math.max(-2.5,Math.min(2.5,dw)),sec=Math.max(.01,Math.min(.5,dd));if(!lv&&!aw){setTimeout(()=>reply({ok:true}),sec*1000/s.speed);return}if(!s.motionStartPose){s.motionStartPose=s.walkBlendFrom&&s.walkBlendAge<.14?s.walkBlendFrom:{angle:s.a,column:0};s.walkBlendFrom=null;s.walkBlendAge=0;s.walkTime=0;s.motionAge=0}s.motion={kind:"drive",v:lv,w:aw,left:sec,dir:Math.sign(lv)||1,done:r=>reply(r,r&&r.error)};return}
 if(msg.name!=="forward"&&msg.name!=="turn")throw Error("알 수 없는 명령: "+msg.name);
 if(!Number.isFinite(v)||Math.abs(v)>(msg.name==="turn"?1440:3000))throw Error("명령 값이 허용 범위를 벗어났습니다.");
 if(s.motion)throw Error("동작이 이미 실행 중입니다.");if(!v){reply(true);return}
 s.motionStartPose=s.walkBlendFrom&&s.walkBlendAge<.14?s.walkBlendFrom:{angle:s.a,column:0};s.walkBlendFrom=null;s.walkBlendAge=0;s.walkTime=0;s.motionAge=0;s.motion={kind:msg.name==="turn"?"turn":"move",left:Math.abs(v),dir:Math.sign(v),done:r=>reply(r,r&&r.error)}
}
function onMessage(e){const m=e.data;if(m.type==="log"){log(m.message);return}if(m.type==="command"){try{command(m)}catch(err){s.worker&&s.worker.postMessage({type:"result",id:m.id,error:err.message})}return}if(m.type==="done"){finish("done");return}if(m.type==="error")finish("error",m.message)}
function finish(kind,error){afterRunPending=true;clearTimeout(s.watchdog);if(s.worker)s.worker.terminate();s.worker=null;s.running=false;if(kind==="error"){status("오류 발생","error");log(error||"코드 실행 오류","error");driveErrors.show(error||"코드 실행 오류")}else{if(Math.hypot(s.x-GOAL.x,s.y-GOAL.y)<GOAL.r+R)s.reached=true;status(s.reached?"목표 도착":"실행 완료",s.reached?"ok":"");log(s.reached?"미션 성공 · 목표에 도착했습니다.":"코드 실행이 끝났습니다.",s.reached?"ok":"")}buttons();metrics();if(afterRunPending){afterRunPending=false;afterRun(kind==="error"?"error":"done",error)}}
function stop(){clearTimeout(s.watchdog);if(s.motion){s.walkBlendFrom={angle:s.a,column:walkColumn()};s.walkBlendAge=0}s.motion=null;s.walkTime=0;s.motionAge=0;s.motionStartPose=null;if(s.worker)s.worker.terminate();s.worker=null;s.running=false;status("중지됨");buttons();log("실행을 중지했습니다.","error")}
function getBlockCommands(){return Array.from($("blocksWorkspace").querySelectorAll(".block-piece")).map(block=>{const name=block.dataset.name;const input=block.querySelector("input");const direction=block.querySelector("[data-direction]");if(["else","end","untilGoal"].includes(name))return{name};if(name==="ifNear")return{name,value:Number(input.value),sensor:Number(block.querySelector("[data-sensor]").value)};if(name==="repeat")return{name,value:Number(input.value)};let value=name==="scan"?undefined:name==="log"?input.value:Number(input.value);if(direction)value*=Number(direction.value);if(name==="wait")value*=1000;return{name:name,value:value}})}
function run(){if(s.running)return;const language=$("language").value;const source=$("code").value.trim();const blocks=language==="blocks"?getBlockCommands():undefined;if(language!=="blocks"&&!source){log("실행할 코드를 입력하거나 '예제 불러오기'를 눌러 주세요.","error");return}if(language==="blocks"&&!blocks.length){log("작업 공간에 블록을 놓거나 '예제 불러오기'를 눌러 주세요.","error");return}s.language=language;s.running=true;status("실행 중","running");driveErrors.clear();buttons();log(LANGUAGE_INFO[language].label+" 코드 실행을 시작합니다.");try{s.worker=new Worker("./control-worker.js");s.worker.onmessage=onMessage;s.worker.onerror=e=>finish("error",e.message);s.worker.postMessage({type:"run",language:language,code:source,blocks:blocks});s.watchdog=setTimeout(()=>{if(s.running){stop();log("60초 제한으로 자동 중지했습니다.","error");afterRun("timeout")}},60000)}catch(e){finish("error",e.message)}}
function reset(){if(s.running)stop();Object.assign(s,{x:START.x,y:START.y,a:0,trail:[{x:START.x,y:START.y}],scan:[],distance:0,time:0,scoredTime:0,walkTime:0,motionAge:0,motionStartPose:null,walkBlendFrom:null,walkBlendAge:0,hits:0,driveContact:false,reached:false,motion:null});status("대기 중");metrics();draw();log("시뮬레이터를 초기화했습니다.")}
function tick(t){if(!s.last)s.last=t;const dt=Math.min((t-s.last)/1000,.05);s.last=t;if(s.walkBlendFrom&&!s.motion){s.walkBlendAge+=dt;if(s.walkBlendAge>=.14)s.walkBlendFrom=null}if(s.running){s.time+=dt;s.scoredTime+=dt*(s.motion?s.speed:1);if(s.motion){s.walkTime+=dt*s.speed;s.motionAge+=dt}const m=s.motion;if(m){if(m.kind==="move"){const d=Math.min(m.left,125*s.speed*dt),a=s.a*Math.PI/180,x=s.x+Math.cos(a)*d*m.dir,y=s.y+Math.sin(a)*d*m.dir;if(collide(x,y)){s.hits++;metrics();log("충돌 감지 · 이동 중단","error");finishMotion({error:"벽에 부딪혀서 멈췄어요. 거리 센서로 앞을 먼저 확인해 보세요."})}else{s.x=x;s.y=y;s.distance+=d;m.left-=d;const p=s.trail[s.trail.length-1];if(Math.hypot(p.x-x,p.y-y)>4)s.trail.push({x:x,y:y});if(m.left<=.01)finishMotion({ok:true})}}else if(m.kind==="drive"){const e=Math.min(m.left,s.speed*dt);m.left-=e;if(m.w)s.a=((s.a-m.w*e*180/Math.PI)%360+360)%360;if(m.v){const d=m.v*e,a=s.a*Math.PI/180,x=s.x+Math.cos(a)*d,y=s.y+Math.sin(a)*d;if(collide(x,y)){if(!s.driveContact){s.driveContact=true;s.hits++;metrics();log("충돌 감지 · 벽에 막혔어요","error")}}else{s.driveContact=false;s.x=x;s.y=y;s.distance+=Math.abs(d);const p=s.trail[s.trail.length-1];if(Math.hypot(p.x-x,p.y-y)>4)s.trail.push({x:x,y:y})}}if(m.left<=1e-4)finishMotion({ok:true})}else{const d=Math.min(m.left,110*s.speed*dt);s.a=(s.a+d*m.dir+360)%360;m.left-=d;if(m.left<=.01)finishMotion({ok:true})}}
 if(!s.reached&&Math.hypot(s.x-GOAL.x,s.y-GOAL.y)<GOAL.r+R){s.reached=true;log("목표 지점에 도착했습니다.","ok")}metrics()}draw();requestAnimationFrame(tick)}
$("code").addEventListener("input",lines);$("code").addEventListener("scroll",()=>$("nums").scrollTop=$("code").scrollTop);$("code").addEventListener("keydown",e=>{if((e.ctrlKey||e.metaKey)&&e.key==="Enter"){e.preventDefault();run()}if(e.key==="Tab"){e.preventDefault();const a=e.target.selectionStart,b=e.target.selectionEnd;e.target.setRangeText("  ",a,b,"end");lines()}});
const codeDrafts={};
const languageSelect=$("language");
const codeEditor=$("code");
const editRow=document.querySelector(".editrow");
const blocksPanel=$("blocksPanel");
const blocksWorkspace=$("blocksWorkspace");
const blockPalette=$("blockPalette");
const blockCategoryButtons=Array.from(document.querySelectorAll(".block-category"));
const BLOCK_LIBRARY={
 forward:{label:"이동",kind:"move",unit:"px",value:130,category:"move",hint:"앞으로 이동"},
 turn:{label:"제자리에서",kind:"move",unit:"° 회전",value:90,category:"move",hint:"회전"},
 setSpeed:{label:"속도를",kind:"control",unit:"배로 설정",value:1,category:"move",hint:"속도"},
 scan:{label:"거리 센서 측정",kind:"sensor",unit:"",value:"",category:"sensor",hint:"로그에 표시"},
 ifNear:{label:"만약",kind:"logic",unit:"px보다 가까우면",value:60,category:"sensor",hint:"거리 조건"},
 else:{label:"아니면",kind:"logic",unit:"",value:"",category:"sensor",hint:"조건이 아닐 때"},
 repeat:{label:"반복",kind:"logic",unit:"번",value:4,category:"control",hint:"횟수"},
 untilGoal:{label:"목표까지 반복",kind:"logic",unit:"",value:"",category:"control"},
 end:{label:"끝",kind:"logic",unit:"",value:"",category:"control",hint:"만약·반복 닫기"},
 wait:{label:"기다리기",kind:"control",unit:"초",value:1,category:"control",hint:"대기"},
 log:{label:"로그 출력",kind:"output",unit:"",value:"목표를 향해 이동합니다",category:"output",hint:"메시지"}
};
let draggedBlock=null;
let blocksInitialized=false;
function createBlock(name,rawValue){
 const meta=BLOCK_LIBRARY[name];if(!meta)return null;
 const block=document.createElement("div");block.className="block-piece block-"+meta.kind;block.dataset.name=name;block.draggable=true;
 const label=document.createElement("span");label.className="block-label";label.textContent=meta.label;block.append(label);
 let direction=null;
 if(name==="forward"||name==="turn"){
  direction=document.createElement("select");direction.dataset.direction="true";direction.setAttribute("aria-label",name==="forward"?"이동 방향":"회전 방향");
  const choices=name==="forward"?[["1","앞으로"],["-1","뒤로"]]:[["-1","왼쪽"],["1","오른쪽"]];
  choices.forEach(([value,text])=>{const option=document.createElement("option");option.value=value;option.textContent=text;direction.append(option)});
  block.append(direction);
 }
 if(name==="ifNear"){
  const sensor=document.createElement("select");sensor.dataset.sensor="true";sensor.setAttribute("aria-label","센서 방향");
  [["2","앞"],["1","왼쪽 앞"],["3","오른쪽 앞"],["0","왼쪽"],["4","오른쪽"]].forEach(([value,text])=>{const option=document.createElement("option");option.value=value;option.textContent=text;sensor.append(option)});
  const tail=document.createElement("span");tail.className="block-unit";tail.textContent="거리가";
  block.append(sensor,tail);
 }
 let input=null;
 if(!["scan","else","end","untilGoal"].includes(name)){
  input=document.createElement("input");input.setAttribute("aria-label",meta.label+" 값");input.type=name==="log"?"text":"number";input.value=rawValue===undefined?meta.value:name==="turn"||name==="forward"?Math.abs(Number(rawValue)):rawValue;input.step=name==="setSpeed"?"0.25":name==="wait"?"0.1":name==="repeat"||name==="ifNear"?"1":"any";if(name==="repeat"){input.min="1";input.max="100"}if(name==="ifNear"){input.min="1";input.max="250"}
  if(name==="setSpeed"){input.min="0.25";input.max="2"}if(name==="wait"){input.min="0";input.max="30"}
  if(direction&&rawValue!==undefined)direction.value=Number(rawValue)<0?"-1":"1";
  block.append(input);
  if(meta.unit){const unit=document.createElement("span");unit.className="block-unit";unit.textContent=meta.unit;block.append(unit)}
 }
 const remove=document.createElement("button");remove.type="button";remove.textContent="×";remove.title="블록 제거";remove.setAttribute("aria-label","블록 제거");remove.onclick=()=>{block.remove();updateBlockHint()};block.append(EditorTools.moveButtons(block,updateBlockHint),remove);
 block.addEventListener("dragstart",event=>{draggedBlock=block;block.classList.add("dragging");event.dataTransfer.effectAllowed="move";event.dataTransfer.setData("text/plain","existing-block")});
 block.addEventListener("dragend",()=>{block.classList.remove("dragging");draggedBlock=null;clearDropMarkers()});
 return block;
}
function updateBlockHint(){const hint=blocksWorkspace.querySelector(".block-drop-hint");if(hint)hint.hidden=Boolean(blocksWorkspace.querySelector(".block-piece"));let depth=0;blocksWorkspace.querySelectorAll(".block-piece").forEach(block=>{const name=block.dataset.name;if(name==="end"||name==="else")depth=Math.max(0,depth-1);block.style.marginLeft=depth*22+"px";if(["ifNear","repeat","untilGoal","else"].includes(name))depth++})}
function addBlock(name,value,before=null){const block=createBlock(name,value);if(!block)return;blocksInitialized=true;const hint=blocksWorkspace.querySelector(".block-drop-hint");blocksWorkspace.insertBefore(block,before||hint||null);updateBlockHint()}
function clearDropMarkers(){blocksWorkspace.querySelectorAll(".drop-before,.drop-after").forEach(block=>block.classList.remove("drop-before","drop-after"))}
function dropTarget(event){const target=event.target.closest(".block-piece");if(!target||target===draggedBlock)return{target:null,before:blocksWorkspace.querySelector(".block-drop-hint")};const before=event.clientY<target.getBoundingClientRect().top+target.offsetHeight/2;target.classList.toggle("drop-before",before);target.classList.toggle("drop-after",!before);return{target:target,before:before?target:target.nextElementSibling}}
function renderPalette(category){blockPalette.replaceChildren();Object.entries(BLOCK_LIBRARY).filter(([,meta])=>meta.category===category).forEach(([name,meta])=>{const button=document.createElement("button");button.type="button";button.className="palette-block palette-"+meta.kind;button.textContent=meta.label+(meta.hint?" · "+meta.hint:"");button.draggable=true;button.setAttribute("aria-label",button.textContent+" 블록을 끌거나 클릭해 추가");button.onclick=()=>addBlock(name);button.addEventListener("dragstart",event=>{draggedBlock=null;event.dataTransfer.effectAllowed="copy";event.dataTransfer.setData("text/plain","new:"+name)});blockPalette.append(button)})}
blockCategoryButtons.forEach(button=>button.addEventListener("click",()=>{blockCategoryButtons.forEach(item=>item.classList.toggle("active",item===button));renderPalette(button.dataset.category)}));
renderPalette("move");
blocksWorkspace.addEventListener("dragover",event=>{event.preventDefault();clearDropMarkers();dropTarget(event);const hint=blocksWorkspace.querySelector(".block-drop-hint");if(hint&&!blocksWorkspace.querySelector(".block-piece"))hint.classList.add("drag-over")});
blocksWorkspace.addEventListener("dragleave",event=>{if(!blocksWorkspace.contains(event.relatedTarget)){clearDropMarkers();const hint=blocksWorkspace.querySelector(".block-drop-hint");if(hint)hint.classList.remove("drag-over")}});
blocksWorkspace.addEventListener("drop",event=>{event.preventDefault();const location=dropTarget(event);const name=event.dataTransfer.getData("text/plain");if(draggedBlock){if(location.target){if(location.before)blocksWorkspace.insertBefore(draggedBlock,location.target);else blocksWorkspace.insertBefore(draggedBlock,location.target.nextElementSibling)}else blocksWorkspace.insertBefore(draggedBlock,location.before||null)}else if(name.startsWith("new:")){addBlock(name.slice(4),undefined,location.before)}clearDropMarkers();const hint=blocksWorkspace.querySelector(".block-drop-hint");if(hint)hint.classList.remove("drag-over");updateBlockHint()});
function loadExample(){const language=languageSelect.value;if(language==="blocks"){if(!EditorTools.confirmBlocks(blocksWorkspace))return false;blocksWorkspace.querySelectorAll(".block-piece").forEach(block=>block.remove());blocksInitialized=true;[[ "forward",130 ],[ "turn",-90 ],[ "forward",335 ],[ "turn",90 ],[ "forward",580 ]].forEach(([name,value])=>addBlock(name,value));EditorTools.markExample(blocksWorkspace);return}if(!EditorTools.confirmCode(codeEditor.value,Object.values(EXAMPLES)))return false;EditorTools.replaceCode(codeEditor,EXAMPLES[language]||EXAMPLES.python);codeDrafts[language]=codeEditor.value}
function updateEditorLanguage(){if(s.language&&s.language!=="blocks")codeDrafts[s.language]=codeEditor.value;const next=languageSelect.value;s.language=next;const info=LANGUAGE_INFO[next];$("filename").textContent=info.file;$("editorStatus").textContent="READY";document.querySelector(".editor .sub").textContent="로봇 동작을 코드로 작성하세요";const isBlocks=next==="blocks";blocksPanel.hidden=!isBlocks;editRow.hidden=isBlocks;if(!isBlocks){codeEditor.value=codeDrafts[next]||"";lines()}(API_ROWS[next]||API_ROWS.python).forEach(([code,desc],index)=>{const row=document.querySelectorAll(".apirow")[index];if(!row)return;row.querySelector("code").textContent=code;row.querySelector("span").textContent=desc;row.title=code+" — "+desc});}
languageSelect.addEventListener("change",updateEditorLanguage);
$("clearBlocks").addEventListener("click",()=>{blocksWorkspace.querySelectorAll(".block-piece").forEach(block=>block.remove());updateBlockHint()});

$("run").onclick=run;$("stop").onclick=stop;$("reset").onclick=reset;$("example").onclick=()=>{if(loadExample()!==false){driveErrors.reset();log("예제 코드를 불러왔습니다.")}};$("clear").onclick=()=>{$("output").innerHTML='<div class="log muted"><time>--:--</time><span>로그를 지웠습니다.</span></div>'};
updateEditorLanguage();
EditorTools.persist({lab:"drive",editor:codeEditor,select:languageSelect,workspace:blocksWorkspace,drafts:codeDrafts,addBlock:name=>addBlock(name),refreshBlocks:updateBlockHint,applyLanguage:updateEditorLanguage});
EditorTools.mobileRun($("example").parentElement,$("run"),$("stop"));
EditorTools.lockWhileRunning($("stop"),[languageSelect,$("example")]);
const driveErrors=EditorTools.errorBox({editor:codeEditor,nums:$("nums"),workspace:blocksWorkspace,foot:$("example").parentElement,select:languageSelect,status:$("editorStatus"),hint:document.getElementById("aiHint")});
$("speed").oninput=e=>{s.speed=Number(e.target.value);$("speedLabel").textContent=s.speed.toFixed(1)+"x"};
window.addEventListener("resize",resize);
const themeToggle=$("themeToggle");
function applyTheme(theme,persist=true){const mode=theme==="neon"?"neon":"midnight";document.documentElement.dataset.theme=mode;const dark=mode==="midnight";themeToggle.setAttribute("aria-pressed",String(dark));themeToggle.setAttribute("aria-label",dark?"네온 포슬린 모드로 전환":"미드나잇 플럼 모드로 전환");themeToggle.title=dark?"네온 포슬린 모드로 전환":"미드나잇 플럼 모드로 전환";const meta=document.querySelector('meta[name="theme-color"]');if(meta)meta.content=mode==="neon"?"#f6f1eb":"#100d18";if(persist){try{localStorage.setItem("roboscript-theme",mode)}catch(_){}}draw()}themeToggle.addEventListener("click",()=>applyTheme(document.documentElement.dataset.theme==="neon"?"midnight":"neon"));
let savedTheme="midnight";try{savedTheme=localStorage.getItem("roboscript-theme")||"midnight"}catch(_){}applyTheme(savedTheme,false);
randomizeWalls();lines();metrics();resize();requestAnimationFrame(tick);
const boardStyle = document.createElement("style");
boardStyle.textContent = ".leaderboard{margin:12px 0;padding:10px;border:1px solid var(--line);border-radius:6px;background:var(--panel)}.lb-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}.lb-head small{display:block;color:var(--muted);font:11px var(--mono);letter-spacing:.1em}.lb-head b{display:block;margin-top:3px;font-size:13px}.lb-head button,.lb-submit{border:1px solid var(--line);border-radius:4px;background:var(--surface);color:var(--text);padding:5px 7px;font-size:12px;cursor:pointer}.lb-head button:hover,.lb-submit:hover:not(:disabled){border-color:var(--lime);color:var(--lime)}.lb-input{display:flex;align-items:center;gap:7px;margin-bottom:7px;color:var(--muted);font-size:12px}.lb-input input{min-width:0;flex:1;padding:5px 7px;border:1px solid var(--line);border-radius:4px;background:var(--code-bg);color:var(--text);font-size:12px}.lb-submit{width:100%;margin:0 0 7px;background:var(--lime);color:var(--buttontext);border-color:var(--lime);font-weight:700}.lb-submit:disabled{opacity:.45;cursor:default}.lb-note{display:block;margin:0 0 8px;color:var(--muted);font-size:11px;line-height:1.4}.lb-list,.history-list{list-style:none;margin:0;padding:0}.lb-list li,.history-list li{min-height:22px;display:flex;align-items:center;gap:7px;border-top:1px solid var(--soft);color:var(--text);font-size:12px}.lb-rank{width:17px;color:var(--muted);font:12px var(--mono)}.lb-player-info{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px}.lb-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.lb-message{overflow:hidden;color:var(--muted);font-size:11px;text-overflow:ellipsis;white-space:nowrap}.lb-score{color:var(--lime);font:12px var(--mono)}.lb-language{padding:2px 4px;border:1px solid var(--line);border-radius:3px;color:var(--muted);font:10px var(--mono);white-space:nowrap}.lb-empty{padding:6px 0;color:var(--muted)!important}.lb-history-head{margin:10px 0 4px;color:var(--muted);font:11px var(--mono);letter-spacing:.09em}.lb-time{color:var(--muted);font:11px var(--mono)}.lb-result{margin-left:auto;color:var(--lime);font-size:11px}.lb-result.fail{color:var(--danger)}.lb-status{color:var(--muted);font:11px var(--mono)}";
document.head.appendChild(boardStyle);

const board = document.createElement("section");
board.className = "leaderboard";
board.innerHTML = '<div class="lb-head"><div><small>PLAYER RECORDS</small><b>리더보드</b></div><span id="lbStatus" class="lb-status" hidden>연결 확인 중</span><button id="lbRefresh" type="button">새로고침</button></div><label class="lb-input" hidden>한 줄 메시지 <input id="playerMessage" maxlength="80" placeholder="기록과 함께 남길 한 줄 (선택)" autocomplete="off"></label><button id="lbSubmit" class="lb-submit" type="button" disabled hidden>실행 기록 제출</button><ol id="lbList" class="lb-list"><li class="lb-empty">기록을 불러오는 중…</li></ol><div class="lb-history-head">내 최근 실행</div><ul id="historyList" class="history-list"><li class="lb-empty">로그인하면 개인 기록을 확인할 수 있습니다.</li></ul>';
document.querySelector(".sim .console").insertAdjacentElement("afterend", board);

const API_BASE = location.hostname === "localhost" ? "http://localhost:3001/api" : "/api";
const lbStatus = document.getElementById("lbStatus");
const lbList = document.getElementById("lbList");
const historyList = document.getElementById("historyList");
const submitButton = document.getElementById("lbSubmit");
const messageInput = document.getElementById("playerMessage");
const loginButton = document.getElementById("loginButton");
const profileButton = document.getElementById("profileButton");
const mypagePage = document.getElementById("mypagePage");
const simulatorPage = document.getElementById("simulatorPage");
const adminPage = document.getElementById("adminPage");
const nicknameInput = document.getElementById("nicknameInput");
const profileMessage = document.getElementById("profileMessage");
const mypageHistory = document.getElementById("mypageHistory");
let currentUser = null;
const PROVIDER_LABELS = { github: "GitHub", google: "Google", kakao: "카카오" };
const loginDialog = document.getElementById("loginDialog");
const loginHint = document.getElementById("loginHint");
const providerButtons = Array.from(loginDialog.querySelectorAll("[data-provider]"));

function updateProviderOptions(enabledProviders, offline = false) {
  const enabled = new Set(enabledProviders || []);
  providerButtons.forEach(button => { button.disabled = !enabled.has(button.dataset.provider); });
  loginHint.textContent = offline
    ? "로그인 서버에 연결하지 못했어요. 서버가 깨어나는 데 1분쯤 걸릴 수 있으니 잠시 뒤 새로고침해 주세요."
    : enabled.size
    ? "로그인을 선택하면 해당 계정으로 인증합니다."
    : "Render 환경변수에 각 OAuth Client ID·Secret과 SESSION_SECRET을 설정해야 활성화됩니다.";
}

async function initializeAuth() {
  const params = new URLSearchParams(location.search);
  try {
    const response = await fetch(API_BASE + "/auth/me", { credentials: "same-origin" });
    const data = await response.json();
    updateProviderOptions(data.enabledProviders);
    aiHintsEnabled = Boolean(data.aiHints);
    currentUser = data.authenticated ? data.user : null;
    document.getElementById("adminLink").hidden = !currentUser?.isAdmin;
    if (currentUser) {
      currentUser.nickname = currentUser.login;
      currentUser.nicknameConfigured = false;
      try {
        const profileResponse = await fetch(API_BASE + "/auth/profile", { credentials: "same-origin" });
        const profile = await profileResponse.json();
        if (profileResponse.ok) {
          currentUser.nickname = profile.nickname || currentUser.login;
          currentUser.nicknameConfigured = profile.configured;
        }
      } catch (_) {}
      loginButton.textContent = "로그아웃";
      loginButton.title = PROVIDER_LABELS[currentUser.provider] + " · " + currentUser.nickname;
      profileButton.title = currentUser.nickname + " 마이페이지";
    } else {
      loginButton.textContent = "로그인";
      loginButton.removeAttribute("title");
    }
  } catch (_) {
    currentUser = null;
    document.getElementById("adminLink").hidden = true;
    updateProviderOptions([], true);
    loginButton.textContent = "로그인";
  }
  await refreshLeaderboard();
  if (params.get("auth") === "unconfigured") {
    const provider = params.get("provider");
    loginHint.textContent = (PROVIDER_LABELS[provider] || "해당") + " 로그인을 켜려면 Render 환경변수에 OAuth 앱 정보를 설정해야 합니다.";
    if (!loginDialog.open) loginDialog.showModal();
    log("선택한 로그인 제공자가 아직 설정되지 않았습니다.", "error");
  } else if (params.get("auth") === "failed") {
    if (!loginDialog.open) loginDialog.showModal();
    loginHint.textContent = "로그인에 실패했습니다. 제공자 설정과 콜백 주소를 확인해 주세요.";
    log("로그인에 실패했습니다. 다시 시도해 주세요.", "error");
  } else if (params.has("login")) {
    log("로그인했습니다. 실행 기록을 제출할 수 있습니다.", "ok");
    if (currentUser && !currentUser.nicknameConfigured) openMypage(true);
    else routeFromLocation();
  } else if (currentPage() !== "home") {
    routeFromLocation();
  }
  if (params.has("auth") || params.has("login")) history.replaceState(history.state, "", location.pathname + (LAB_PAGES.includes(currentPage()) ? "#" + currentPage() : ""));
}

loginButton.addEventListener("click", async function () {
  if (!currentUser) { loginDialog.showModal(); return; }
  try {
    await fetch(API_BASE + "/auth/logout", { method: "POST", credentials: "same-origin" });
    currentUser = null;
    loginButton.textContent = "로그인";
    loginButton.removeAttribute("title");
    profileButton.title = "마이페이지";
    history.replaceState({ page: "home" }, "", location.pathname);
    routeFromLocation();
    await refreshLeaderboard();
  } catch (_) { log("로그아웃을 완료하지 못했습니다.", "error"); }
});

async function openMypage(setup = false, navigate = true) {
  if (!currentUser) { loginDialog.showModal(); return; }
  if (navigate && currentPage() !== "mypage") history.pushState({ page: "mypage", fromPage: true }, "", location.pathname);
  showPage("mypage");
  nicknameInput.value = currentUser.nickname || currentUser.login;
  document.getElementById("profileAccount").textContent = PROVIDER_LABELS[currentUser.provider] + " 계정 · " + currentUser.login;
  profileMessage.textContent = setup ? "리더보드에 표시할 닉네임을 먼저 설정해 주세요." : "닉네임은 리더보드와 실행 기록에 표시됩니다.";
  await Promise.all([loadProfile(), loadMypageHistory()]);
}

// Pages live in history.state; lab pages also get a hash (/#maze) so they can be linked and bookmarked.
const LAB_PAGES = ["drive", "arm", "line", "maze", "draw"];
function currentPage() {
  const page = (history.state && history.state.page) || location.hash.slice(1);
  return ["mypage", "admin", "drive", "arm", "line", "maze", "draw"].includes(page) ? page : "home";
}
const landingPage = document.getElementById("landingPage");
const armPage = document.getElementById("armPage");
const linePage = document.getElementById("linePage");
const mazePage = document.getElementById("mazePage");
const drawPage = document.getElementById("drawPage");
// Show exactly one page; "home" is the lab landing page, "drive" the driving simulator.
function showPage(name) {
  landingPage.hidden = name !== "home";
  simulatorPage.hidden = name !== "drive";
  mypagePage.hidden = name !== "mypage";
  adminPage.hidden = name !== "admin";
  armPage.hidden = name !== "arm";
  linePage.hidden = name !== "line";
  mazePage.hidden = name !== "maze";
  drawPage.hidden = name !== "draw";
  const titles = { drive: "주행 로봇", arm: "로봇팔", line: "라인 트레이서", maze: "미로 탐색", draw: "그림 그리기 로봇", mypage: "마이페이지", admin: "관리자" };
  document.title = (titles[name] ? titles[name] + " · " : "") + "RoboScript — 로봇 제어 시뮬레이터";
  if (name === "drive") { loadDriveImages(); requestAnimationFrame(resize); }
  if (name === "arm" && window.armLab) window.armLab.show();
  if (name === "line" && window.lineLab) window.lineLab.show();
  if (name === "maze" && window.mazeLab) window.mazeLab.show();
  if (name === "draw" && window.drawLab) window.drawLab.show();
}
function openLab(lab) {
  if (!LAB_PAGES.includes(lab)) return;
  if (currentPage() !== lab) history.pushState({ page: lab }, "", location.pathname + "#" + lab);
  showPage(lab);
  scrollTo(0, 0);
}
document.querySelector("[data-scroll-labs]").addEventListener("click", () => document.getElementById("labs").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
document.querySelectorAll("[data-open-lab]").forEach(button => button.addEventListener("click", () => openLab(button.dataset.openLab)));
// After signing in, the API sends the browser back to /?login=…; return to the lab that started the sign-in.
try {
  const back = sessionStorage.getItem("roboscript-return");
  sessionStorage.removeItem("roboscript-return");
  if (LAB_PAGES.includes(back) && /[?&](login|auth)=/.test(location.search) && !location.hash) history.replaceState({ page: back }, "", location.pathname + location.search + "#" + back);
} catch (_) {}
// /#maze opens that lab. Old bookmarks such as /#mypage still open the page once, then the hash is dropped.
if (LAB_PAGES.includes(location.hash.slice(1))) history.replaceState({ page: location.hash.slice(1) }, "", location.pathname + location.search + location.hash);
else if (location.hash === "#mypage" || location.hash === "#admin") history.replaceState({ page: location.hash.slice(1) }, "", location.pathname + location.search);
else if (location.hash) history.replaceState(history.state, "", location.pathname + location.search);
// Lab pages need no login, so show them as soon as every lab script has loaded instead of waiting for the API.
document.addEventListener("DOMContentLoaded", () => { if (LAB_PAGES.includes(currentPage())) showPage(currentPage()); });

function routeFromLocation() {
  const page = currentPage();
  if (page === "admin") {
    if (currentUser?.isAdmin) { showPage("admin"); loadAdminOverview(); }
    else { history.replaceState({ page: "home" }, "", location.pathname); showPage("home"); if (!currentUser) loginDialog.showModal(); }
  } else if (page === "mypage") {
    if (currentUser) openMypage(false, false);
    else { history.replaceState({ page: "home" }, "", location.pathname); showPage("home"); loginDialog.showModal(); }
  } else {
    showPage(page);
  }
}
window.addEventListener("popstate", routeFromLocation);

async function loadProfile() {
  try {
    const response = await fetch(API_BASE + "/auth/profile", { credentials: "same-origin" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "프로필을 불러오지 못했습니다.");
    nicknameInput.value = data.nickname || currentUser.login;
    currentUser.nickname = data.nickname || currentUser.login;
    currentUser.nicknameConfigured = data.configured;
  } catch (error) { profileMessage.textContent = error.message; }
}

function renderMypageHistory(entries) {
  if (!entries.length) { emptyList(mypageHistory, "아직 제출한 실행 기록이 없습니다."); return; }
  mypageHistory.replaceChildren();
  entries.forEach(entry => {
    const row = document.createElement("li");
    const stamp = document.createElement("span");
    const result = document.createElement("span");
    const score = document.createElement("span");
    stamp.className = "lb-time";
    stamp.textContent = new Date(entry.created_at).toLocaleDateString();
    result.className = "lb-result" + (entry.success ? "" : " fail");
    result.textContent = entry.success ? "성공" : "미션 미완료";
    score.className = "lb-score";
    score.textContent = Number(entry.score).toLocaleString() + "점";
    const language = document.createElement("small");
    language.className = "lb-language";
    language.textContent = ({ arm: "로봇팔 · ", line: "라인 트레이서 · ", maze: "미로 탐색 · " }[entry.lab] || "주행 · ") + (LANGUAGE_LABELS[entry.language] || entry.language || "—");
    row.append(stamp, language, result, score);
    mypageHistory.appendChild(row);
  });
}

async function loadMypageHistory() {
  emptyList(mypageHistory, "불러오는 중…");
  try {
    const response = await fetch(API_BASE + "/runs?limit=10", { credentials: "same-origin" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "기록을 불러오지 못했습니다.");
    renderMypageHistory(data.entries || []);
  } catch (error) { emptyList(mypageHistory, error.message); }
}

profileButton.addEventListener("click", () => openMypage());
document.getElementById("homeLink").addEventListener("click", event => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (currentPage() !== "home") history.pushState({ page: "home" }, "", location.pathname);
  routeFromLocation();
  scrollTo(0, 0);
});
document.getElementById("adminLink").addEventListener("click", () => { history.pushState({ page: "admin", fromPage: true }, "", location.pathname); routeFromLocation(); });
document.getElementById("adminBack").addEventListener("click", () => { history.replaceState({ page: "mypage" }, "", location.pathname); routeFromLocation(); });

const adminStatus = document.getElementById("adminStatus");
const adminAccounts = document.getElementById("adminAccounts");
const adminEntries = document.getElementById("adminEntries");
function adminCell(row, value) { const cell = document.createElement("td"); cell.textContent = value == null || value === "" ? "—" : String(value); row.append(cell); return cell; }
async function loadAdminOverview() {
  adminStatus.textContent = "불러오는 중…";
  try {
    const response = await fetch(API_BASE + "/admin/overview", { credentials: "same-origin" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "관리자 데이터를 불러오지 못했습니다.");
    adminAccounts.replaceChildren(); adminEntries.replaceChildren();
    (data.accounts || []).forEach(account => {
      const row = document.createElement("tr");
      adminCell(row, PROVIDER_LABELS[account.provider] || account.provider);
      adminCell(row, account.account_name);
      adminCell(row, account.nickname || "미설정");
      adminCell(row, account.run_count);
      adminCell(row, account.last_login_at ? new Date(account.last_login_at).toLocaleString() : "—");
      const actions = document.createElement("td");
      if (!account.is_self) {
        const removeAccount = document.createElement("button");
        removeAccount.type = "button";
        removeAccount.className = "admin-delete";
        removeAccount.textContent = "탈퇴";
        const confirmation = document.createElement("div");
        confirmation.className = "admin-account-confirm";
        confirmation.hidden = true;
        const accountLabel = document.createElement("span");
        accountLabel.textContent = (PROVIDER_LABELS[account.provider] || account.provider) + " · " + account.account_name + " 계정의 닉네임·실행 기록이 모두 삭제됩니다.";
        const confirmAccount = document.createElement("button");
        confirmAccount.type = "button";
        confirmAccount.className = "admin-delete";
        confirmAccount.textContent = "정말 탈퇴";
        const cancelAccount = document.createElement("button");
        cancelAccount.type = "button";
        cancelAccount.textContent = "취소";
        removeAccount.onclick = () => { removeAccount.hidden = true; confirmation.hidden = false; };
        cancelAccount.onclick = () => { confirmation.hidden = true; removeAccount.hidden = false; };
        confirmAccount.onclick = async () => {
          confirmAccount.disabled = true;
          try {
            const providerId = account.user_id.slice(account.provider.length + 1);
            const res = await fetch(API_BASE + "/admin/accounts/" + encodeURIComponent(account.provider) + "/" + encodeURIComponent(providerId), { method: "DELETE", credentials: "same-origin" });
            const payload = await res.json();
            if (!res.ok) throw new Error(payload.error || "계정을 삭제하지 못했습니다.");
            adminStatus.textContent = "계정과 실행 기록 " + payload.deletedRuns + "개를 삭제했습니다.";
            await loadAdminOverview();
            await refreshLeaderboard();
          } catch (error) { adminStatus.textContent = error.message; confirmAccount.disabled = false; }
        };
        confirmation.append(accountLabel, confirmAccount, cancelAccount);
        actions.append(removeAccount, confirmation);
      } else actions.textContent = "관리자 계정";
      row.append(actions);
      adminAccounts.append(row);
    });
    (data.entries || []).forEach(entry => {
      const row = document.createElement("tr"); row.className = "admin-row";
      const when = document.createElement("td"); when.textContent = new Date(entry.created_at).toLocaleString() + (entry.success ? " · 성공" : " · 미완료"); row.append(when);
      adminCell(row, entry.account_name ? (PROVIDER_LABELS[entry.provider] || entry.provider) + " · " + entry.account_name : entry.user_id ? entry.user_id.split(":")[0] + " · 계정 정보 미수집" : "이전 익명 기록");
      const nickname = document.createElement("input"); nickname.value = entry.player_name || ""; nickname.maxLength = 24; nickname.setAttribute("aria-label", "닉네임"); const nickCell = document.createElement("td"); nickCell.append(nickname); row.append(nickCell);
      const message = document.createElement("input"); message.value = entry.message || ""; message.maxLength = 80; message.className = "admin-message"; message.setAttribute("aria-label", "한 줄 메시지"); const msgCell = document.createElement("td"); msgCell.append(message); row.append(msgCell);
      const score = document.createElement("input"); score.type = "number"; score.min = "0"; score.max = "1000000"; score.value = entry.score; score.setAttribute("aria-label", "점수"); const scoreCell = document.createElement("td"); scoreCell.append(score); row.append(scoreCell);
      const actions = document.createElement("td"); const save = document.createElement("button"); save.type = "button"; save.textContent = "저장"; save.onclick = async () => { save.disabled = true; try { const res = await fetch(API_BASE + "/admin/runs/" + encodeURIComponent(entry.id), { method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ player_name: nickname.value, message: message.value, score: Number(score.value) }) }); const payload = await res.json(); if (!res.ok) throw new Error(payload.error); adminStatus.textContent = "기록을 수정했습니다."; await loadAdminOverview(); await refreshLeaderboard(); } catch (error) { adminStatus.textContent = error.message; } finally { save.disabled = false; } };
      const remove = document.createElement("button"); remove.type = "button"; remove.className = "admin-delete"; remove.textContent = "삭제"; remove.onclick = async () => { if (!window.confirm("이 실행 기록을 삭제할까요? 삭제하면 복구할 수 없습니다.")) return; remove.disabled = true; try { const res = await fetch(API_BASE + "/admin/runs/" + encodeURIComponent(entry.id), { method: "DELETE", credentials: "same-origin" }); const payload = await res.json(); if (!res.ok) throw new Error(payload.error); adminStatus.textContent = "기록을 삭제했습니다."; await loadAdminOverview(); await refreshLeaderboard(); } catch (error) { adminStatus.textContent = error.message; remove.disabled = false; } };
      actions.append(save, remove); row.append(actions); adminEntries.append(row);
    });
    if (!(data.accounts || []).length) { const row = document.createElement("tr"); const cell = adminCell(row, "등록된 로그인 계정이 없습니다."); cell.colSpan = 6; adminAccounts.append(row); }
    if (!(data.entries || []).length) { const row = document.createElement("tr"); adminCell(row, "저장된 실행 기록이 없습니다."); adminEntries.append(row); }
    adminStatus.textContent = "계정 " + (data.accounts || []).length + "개 · 기록 " + (data.entries || []).length + "개";
  } catch (error) { adminStatus.textContent = error.message; }
}
document.getElementById("profileForm").addEventListener("submit", async event => {
  event.preventDefault();
  const nickname = nicknameInput.value.trim().replace(/\s+/g, " ");
  if (nickname.length < 2 || nickname.length > 24 || /[<>\r\n]/.test(nickname)) {
    profileMessage.textContent = "닉네임은 2~24자로 입력해 주세요.";
    return;
  }
  const save = document.getElementById("saveNickname");
  save.disabled = true;
  save.textContent = "저장 중…";
  try {
    const response = await fetch(API_BASE + "/auth/profile", { method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ nickname }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "저장하지 못했습니다.");
    currentUser.nickname = data.nickname;
    currentUser.nicknameConfigured = true;
    loginButton.title = PROVIDER_LABELS[currentUser.provider] + " · " + data.nickname;
    profileButton.title = data.nickname + " 마이페이지";
    profileMessage.textContent = "닉네임을 저장했습니다.";
    await refreshLeaderboard();
    await loadMypageHistory();
  } catch (error) { profileMessage.textContent = error.message; }
  finally { save.disabled = false; save.textContent = "저장"; }
});

document.getElementById("closeLogin").addEventListener("click", () => loginDialog.close());
providerButtons.forEach(button => button.addEventListener("click", () => {
  try { sessionStorage.setItem("roboscript-return", currentPage()); } catch (_) {}
  location.assign(API_BASE + "/auth/" + button.dataset.provider);
}));

function emptyList(target, message) {
  const row = document.createElement("li");
  row.className = "lb-empty";
  row.textContent = message;
  target.replaceChildren(row);
}

function renderLeaderboard(entries) {
  if (!entries.length) return emptyList(lbList, "아직 성공 기록이 없습니다.");
  lbList.replaceChildren();
  entries.forEach(function (entry, index) {
    const row = document.createElement("li");
    const rank = document.createElement("span");
    const name = document.createElement("span");
    const score = document.createElement("b");
    rank.className = "lb-rank";
    rank.textContent = String(index + 1).padStart(2, "0");
    name.className = "lb-name";
    name.textContent = entry.player_name;
    score.className = "lb-score";
    score.textContent = Number(entry.score).toLocaleString() + "점";
    const language = document.createElement("small");
    language.className = "lb-language";
    language.textContent = LANGUAGE_LABELS[entry.language] || entry.language || "—";
    const playerInfo = document.createElement("span");
    playerInfo.className = "lb-player-info";
    playerInfo.appendChild(name);
    if (entry.message) {
      const message = document.createElement("small");
      message.className = "lb-message";
      message.textContent = entry.message;
      message.title = entry.message;
      playerInfo.appendChild(message);
    }
    row.append(rank, playerInfo, language, score);
    lbList.appendChild(row);
  });
}

function renderHistory(entries) {
  if (!entries.length) return emptyList(historyList, "아직 제출한 실행 기록이 없습니다.");
  historyList.replaceChildren();
  entries.forEach(function (entry) {
    const row = document.createElement("li");
    const stamp = document.createElement("span");
    const result = document.createElement("span");
    const score = document.createElement("span");
    stamp.className = "lb-time";
    stamp.textContent = new Date(entry.created_at).toLocaleDateString();
    result.className = "lb-result" + (entry.success ? "" : " fail");
    result.textContent = entry.success ? "성공" : "미션 미완료";
    score.className = "lb-score";
    score.textContent = Number(entry.score).toLocaleString() + "점";
    const language = document.createElement("small");
    language.className = "lb-language";
    language.textContent = LANGUAGE_LABELS[entry.language] || entry.language || "—";
    row.append(stamp, language, result, score);
    historyList.appendChild(row);
  });
}

function lockLeaderboard() {
  board.querySelector(".lb-input").hidden = true;
  submitButton.hidden = true;
  emptyList(historyList, "로그인하면 성공 기록을 리더보드에 올리고, 내 실행 기록도 여기서 볼 수 있어요.");
}

async function refreshLeaderboard() {
  const isSignedIn = Boolean(currentUser);
  board.querySelector(".lb-input").hidden = !isSignedIn;
  submitButton.hidden = !isSignedIn;
  document.getElementById("lbRefresh").hidden = false;
  try {
    const response = await fetch(API_BASE + "/leaderboard?limit=5&lab=drive");
    if (!response.ok) throw new Error("API unavailable");
    const data = await response.json();
    lbStatus.textContent = "API ONLINE";
    renderLeaderboard(data.entries || []);
    await refreshHistory();
  } catch (_) {
    lbStatus.textContent = "API OFFLINE";
    emptyList(lbList, "기록 서버가 깨어나는 중일 수 있어요. 잠시 뒤 새로고침을 눌러 주세요.");
    emptyList(historyList, "기록 서버에 연결할 수 없습니다.");
  }
}

async function refreshHistory() {
  if (!currentUser) return lockLeaderboard();
  try {
    const response = await fetch(API_BASE + "/runs?limit=5&lab=drive");
    if (!response.ok) throw new Error("API unavailable");
    const data = await response.json();
    renderHistory(data.entries || []);
  } catch (_) {
    emptyList(historyList, "기록 서버에 연결할 수 없습니다.");
  }
}

async function submitRunRecord() {
  if (!s.latestRun) return;
  submitButton.disabled = true;
  submitButton.textContent = "저장 중…";
  try {
    const response = await fetch(API_BASE + "/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: messageInput.value.trim(),
        success: s.latestRun.success,
        distancePx: s.latestRun.distancePx,
        durationMs: s.latestRun.durationMs,
        collisions: s.latestRun.collisions,
        language: s.latestRun.language
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "기록을 저장하지 못했습니다.");
    log("실행 기록 저장 · " + Number(data.run.score).toLocaleString() + "점", "ok");
    s.latestRun = null;
    await refreshLeaderboard();
  } catch (error) {
    log(error.message || "기록 서버에 연결할 수 없습니다.", "error");
    submitButton.disabled = false;
  } finally {
    submitButton.textContent = "실행 기록 제출";
  }
}

const originalFinish = finish;
finish = function (kind, error) {
  originalFinish(kind, error);
  if (kind === "done") {
    const success = Math.hypot(s.x - GOAL.x, s.y - GOAL.y) <= GOAL.r + R;
    s.latestRun = {
      success: success,
      distancePx: Math.round(s.distance),
      durationMs: Math.round(s.scoredTime * 1000),
      collisions: s.hits,
      language: s.language || languageSelect.value
    };
    submitButton.disabled = false;
  }
};

const originalRun = run;
run = function () {
  s.latestRun = null;
  submitButton.disabled = true;
  originalRun();
};
$("run").onclick = run;
$("wallReset").addEventListener("click",function(){if(s.running)stop();randomizeWalls();status("벽 위치를 다시 배치했습니다.");log("벽 세 개의 위치를 무작위로 변경했습니다.")});
$("reset").addEventListener("click", function () {
  s.latestRun = null;
  submitButton.disabled = true;
});
submitButton.addEventListener("click", submitRunRecord);
$("lbRefresh").addEventListener("click", refreshLeaderboard);
initializeAuth();


// ---- AI coaching: after 3 failed runs in a row, ask the AI why the last run failed ----
let afterRunPending = false;
let aiHintsEnabled = false;
let failStreak = 0;
let lastHintKey = "";
const aiHint = document.getElementById("aiHint");
const aiHintBody = document.getElementById("aiHintBody");
const aiHintMeta = document.getElementById("aiHintMeta");
const aiHintLogin = document.getElementById("aiHintLogin");
document.getElementById("aiHintClose").addEventListener("click", () => { aiHint.hidden = true; });
let offeredHint = null;
aiHintLogin.addEventListener("click", () => {
  if (aiHint.dataset.state === "offer" && offeredHint) { lastHintKey = runSignature(); requestAiHint(...offeredHint); return; }
  loginDialog.showModal();
});
// After a failed run (before the automatic tip on the third), offer a tip on request.
function offerAiHint(kind, error) {
  if (currentUser && !aiHintsEnabled) return;
  offeredHint = [kind === "done" ? "incomplete" : kind, error];
  showAiHint("offer", (kind === "error" ? "코드를 실행하다 오류가 났어요. 오류 내용은 편집기 바로 아래에 있어요." : kind === "timeout" ? "시간 제한 안에 끝나지 않았어요." : "이번 실행은 목표에 닿지 못했어요.") + " 막혔다면 AI에게 원인을 물어볼 수 있어요.");
}

function showAiHint(state, text, meta = "") {
  aiHint.hidden = false;
  aiHint.dataset.state = state;
  aiHintBody.textContent = text;
  aiHintMeta.textContent = meta;
  aiHintLogin.hidden = state !== "login" && state !== "offer";
  aiHintLogin.textContent = state === "offer" ? "AI 조언 받기" : "로그인";
}

function runSignature() {
  return s.language + "|" + (s.language === "blocks" ? JSON.stringify(getBlockCommands()) : $("code").value);
}

function afterRun(kind, error) {
  if (kind === "done" && s.reached) {
    failStreak = 0;
    lastHintKey = "";
    aiHint.hidden = true;
    if (!currentUser) log("로그인하면 이 기록을 리더보드에 올릴 수 있어요.");
    return;
  }
  failStreak += 1;
  if (failStreak < 3) { offerAiHint(kind, error); return; }
  const key = runSignature();
  if (key === lastHintKey) return;
  lastHintKey = key;
  requestAiHint(kind === "done" ? "incomplete" : kind, error);
}

async function requestAiHint(kind, error) {
  if (!currentUser) {
    showAiHint("login", (failStreak > 1 ? failStreak + "번 연속으로 " : "") + "목표에 닿지 못했어요. 로그인하면 AI가 실패 원인과 고칠 방법을 알려 줘요.");
    lastHintKey = "";
    return;
  }
  if (!aiHintsEnabled) return;
  showAiHint("loading", "AI가 마지막 실행을 살펴보고 있어요…", failStreak > 1 ? failStreak + "번 연속 실패" : "");
  const language = s.language;
  const logs = Array.from(document.querySelectorAll("#output .log span"), span => span.textContent).slice(-30);
  const payload = {
    language,
    code: language === "blocks" ? "" : $("code").value,
    blocks: language === "blocks" ? getBlockCommands() : [],
    failures: failStreak,
    outcome: { kind, error: error || "", collisions: s.hits, distancePx: Math.round(s.distance), seconds: Math.round(s.time * 10) / 10, logs },
    scene: {
      start: START,
      goal: GOAL,
      robot: { x: Math.round(s.x), y: Math.round(s.y), angle: Math.round(((s.a % 360) + 360) % 360) },
      walls: OB.map(wall => ({ x: wall.x, y: wall.y, w: wall.w, h: wall.h }))
    }
  };
  try {
    const response = await fetch(API_BASE + "/hint", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "AI 조언을 받지 못했어요.");
    showAiHint("tip", data.tip, (failStreak > 1 ? failStreak + "번 연속 실패 · " : "") + "AI가 코드와 실행 결과를 분석했어요");
  } catch (requestError) {
    lastHintKey = "";
    showAiHint("error", requestError.message || "AI 조언을 받지 못했어요.");
  }
}
