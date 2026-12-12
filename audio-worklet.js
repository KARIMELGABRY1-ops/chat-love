class ChatAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.phase=0; this.sum=0; this.n=0; this.frame=new Uint8Array(322); this.frame[0]=80; this.frame[1]=3; this.pos=2;
    this.fifo=new Float32Array(3200); this.read=0; this.write=0; this.len=0; this.run=false; this.outPhase=0; this.a=0;this.b=0;this.gaps=0;
    this.port.onmessage=({data})=>{
      if(data==='clear'){this.read=this.write=this.len=0;this.run=false;this.pos=2;return;}
      if(this.len+data.length>1920){this.read=this.write=this.len=0;this.run=false;}
      for(const v of data){const u=~v&255; const m=(((u&15)<<3)+132)<<((u>>4)&7);this.fifo[this.write]=((u&128)?132-m:m-132)/32768;this.write=(this.write+1)%3200;this.len++;}
    };
  }
  sample(){if(!this.len)return 0;const v=this.fifo[this.read];this.read=(this.read+1)%3200;this.len--;return v;}
  encode(v){let a=Math.min(32635,Math.abs(v*32768)) + 132;let e=7;while(e>0 && a < (1<<(e+7)))e--;return ~( (v<0?128:0) | (e<<4) | ((a>>(e+3))&15) );}
  process(inputs,outputs){
    const i=inputs[0]?.[0], o=outputs[0]?.[0];
    if(i)for(const v of i){this.phase+=8000;this.sum+=v;this.n++;if(this.phase>=sampleRate){this.phase-=sampleRate;this.frame[this.pos++]=this.encode(this.sum/this.n);this.sum=0;this.n=0;if(this.pos===322){this.port.postMessage(this.frame,[this.frame.buffer]);this.frame=new Uint8Array(322);this.frame[0]=80;this.frame[1]=3;this.pos=2;}}}
    if(o)for(let j=0;j<o.length;j++){
      if(!this.run && this.len>=640){this.run=true;this.a=this.sample();this.b=this.sample();this.outPhase=0;this.port.postMessage('playout');}
      if(!this.run){o[j]=0;continue;}
      o[j]=this.a+(this.b-this.a)*this.outPhase/sampleRate;this.outPhase+=8000;
      if(this.outPhase>=sampleRate){this.outPhase-=sampleRate;this.a=this.b;this.b=this.sample();if(!this.len){this.run=false;this.port.postMessage('gap');}}
    }
    return true;
  }
}
registerProcessor('chat-audio',ChatAudio);
