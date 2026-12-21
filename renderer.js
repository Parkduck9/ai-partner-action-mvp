'use strict';
class RuinRenderer {
  constructor(canvas) {
    this.canvas=canvas;
    const gl=this.gl=canvas.getContext('webgl',{antialias:true,alpha:false});
    if(!gl)throw new Error('WebGL을 사용할 수 없어. Chrome 또는 Edge에서 하드웨어 가속을 확인해줘.');
    const vertex=`
      attribute vec3 aPosition; attribute float aLight;
      uniform vec3 uCenter,uSize,uEye,uColor; uniform vec2 uYaw,uPitch,uLens;
      uniform vec2 uModel; varying vec3 vColor; varying float vDepth;
      void main(){
        vec3 p=aPosition*uSize;
        p.xz=vec2(p.x*uModel.x+p.z*uModel.y,p.z*uModel.x-p.x*uModel.y);
        vec3 q=p+uCenter-uEye;
        float x=q.x*uYaw.x-q.z*uYaw.y;
        float z=q.x*uYaw.y+q.z*uYaw.x;
        float y=q.y*uPitch.x-z*uPitch.y;
        z=q.y*uPitch.y+z*uPitch.x;
        gl_Position=vec4(x*uLens.x,y*uLens.y,z*1.001-.16,z);
        vDepth=z;vColor=uColor*aLight;
      }`;
    const fragment=`
      precision mediump float; varying vec3 vColor; varying float vDepth;
      void main(){float fog=1.0-exp(-max(0.0,vDepth)*.029);
        gl_FragColor=vec4(mix(vColor,vec3(.157,.230,.244),fog),1.0);}
    `;
    const shader=(kind,source)=>{
      const s=gl.createShader(kind);gl.shaderSource(s,source);gl.compileShader(s);
      if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));return s;
    };
    const program=gl.createProgram();
    gl.attachShader(program,shader(gl.VERTEX_SHADER,vertex));gl.attachShader(program,shader(gl.FRAGMENT_SHADER,fragment));
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    this.u=Object.fromEntries(['Center','Size','Eye','Color','Yaw','Pitch','Lens','Model'].map(n=>[n,gl.getUniformLocation(program,'u'+n)]));
    const corners=[[-.5,-.5,-.5],[.5,-.5,-.5],[.5,.5,-.5],[-.5,.5,-.5],[-.5,-.5,.5],[.5,-.5,.5],[.5,.5,.5],[-.5,.5,.5]];
    const faces=[[0,1,2,3,.83],[4,5,6,7,.74],[0,4,7,3,.63],[1,5,6,2,.88],[3,2,6,7,1],[0,1,5,4,.48]];
    const data=[];
    for(const [a,b,c,d,light] of faces)for(const i of [a,b,c,a,c,d])data.push(...corners[i],light);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(data),gl.STATIC_DRAW);
    for(const [name,size,offset] of [['aPosition',3,0],['aLight',1,12]]){
      const location=gl.getAttribLocation(program,name);gl.enableVertexAttribArray(location);gl.vertexAttribPointer(location,size,gl.FLOAT,false,16,offset);
    }
    gl.enable(gl.DEPTH_TEST);gl.clearColor(.157,.230,.244,1);
  }
  begin(camera) {
    const {canvas,gl,u}=this,dpr=Math.min(devicePixelRatio||1,1.5);
    const width=Math.round(canvas.clientWidth*dpr),height=Math.round(canvas.clientHeight*dpr);
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
    gl.viewport(0,0,width,height);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    this.camera=camera;this.aspect=width/Math.max(1,height);
    gl.uniform3f(u.Eye,camera.x,camera.y,camera.z);
    gl.uniform2f(u.Yaw,Math.cos(camera.yaw),Math.sin(camera.yaw));
    gl.uniform2f(u.Pitch,Math.cos(camera.pitch),Math.sin(camera.pitch));
    gl.uniform2f(u.Lens,1.38/this.aspect,1.38);
  }
  box(x,y,z,w,h,d,color,yaw=0) {
    const {gl,u}=this;gl.uniform3f(u.Center,x,y,z);gl.uniform3f(u.Size,w,h,d);
    gl.uniform3fv(u.Color,color);gl.uniform2f(u.Model,Math.cos(yaw),Math.sin(yaw));gl.drawArrays(gl.TRIANGLES,0,36);
  }
  project(x,y,z) {
    const c=this.camera,dx=x-c.x,dy=y-c.y,dz=z-c.z;
    const side=dx*Math.cos(c.yaw)-dz*Math.sin(c.yaw);
    const depth=dx*Math.sin(c.yaw)+dz*Math.cos(c.yaw);
    const vertical=dy*Math.cos(c.pitch)-depth*Math.sin(c.pitch);
    const forward=dy*Math.sin(c.pitch)+depth*Math.cos(c.pitch);
    if(forward<.2)return null;
    return {x:50+50*side*1.38/this.aspect/forward,y:50-50*vertical*1.38/forward};
  }
}
