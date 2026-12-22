import {rig,prng,G} from './lib.mjs';
// same generator as the randomised test; how long do waits get in the compared part?
let n=0,mt=0,seed=1,mx=0,hist={},pre=[];
while(n<60000&&mt<1700){const rand=prng(seed++),b=rig(G.patched,{opts:{budgetMs:7}});let gpu=5,dt=1/60,left=0,p=0;
 while(n<60000&&mt<1700){if(left--<=0){left=60+rand()*1500;gpu=[1,3,6,9,16,50][Math.floor(rand()*6)];dt=[1/144,1/60,1/60,1/45,1/30,1/12][Math.floor(rand()*6)];}
 const noise=.7+rand()*.6,ready=rand()>.2,dis=rand()<.02,d=rand()<.002?.5:dt*(.9+rand()*.2),lost=rand()<.0002;b.hw.gpu=gpu*noise*b.gov.scale**2;b.hw.ready=ready;b.hw.disjoint=dis;if(lost){b.ctx.glGen++;b.hw.open=false;}b.frame(d);n++;p++;mt+=d;mx=Math.max(mx,b.gov.upWait);hist[b.gov.upWait+'/L'+b.gov.level]=(hist[b.gov.upWait+'/L'+b.gov.level]||0)+1;if(b.gov.fail.some(x=>x>0))break;}pre.push(p);}
console.log({n,sec:mt|0,mx,hist,pre});
