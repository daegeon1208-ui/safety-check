/* 안전관리 사이트(hwangjaeyun.pythonanywhere.com)에서 북마클릿으로 불러 쓰는 스크립트.
   지금 화면에서 고른 날짜의 중점관리 사진을 모아, 북마클릿이 열어 둔 점검표 앱 창으로 보낸다.
   사이트에는 아무것도 쓰지 않고 읽기만 한다. */
(async function(){
  const SITE="hwangjaeyun.pythonanywhere.com", APP="https://daegeon1208-ui.github.io";
  if(location.host!==SITE){ alert("안전관리 사이트에서 눌러 주세요."); return; }
  if(window.__scBusy) return; window.__scBusy=true;

  const box=document.createElement("div");
  box.style.cssText="position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:99999;max-width:92vw;background:#111;color:#fff;font:600 14px/1.5 sans-serif;padding:12px 16px;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.35);white-space:pre-line";
  document.body.appendChild(box);
  const say=(t,end)=>{ box.textContent=t; if(end){ window.__scBusy=false; setTimeout(()=>box.remove(),6000); box.onclick=()=>box.remove(); } };

  const w=window.__scWin; window.__scWin=null;
  if(!w){ say("점검표 앱 창을 열지 못했어요.\n브라우저에서 이 사이트의 팝업을 허용한 뒤 다시 눌러 주세요.",1); return; }

  try{
    const btn=document.querySelector('button.day[aria-pressed="true"]');
    const day=btn && btn.dataset.day;
    if(!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)){ say("날짜를 찾지 못했어요. 위쪽 날짜를 한 번 누른 뒤 다시 해 주세요.",1); return; }

    // 페이지 안의 항목 목록 const R=[[등급,업체,위험요인,대책1,대책2],...]
    const src=[...document.scripts].map(s=>s.textContent).join("\n");
    const s=src.indexOf("const R=");
    if(s<0){ say("사이트 항목 목록을 읽지 못했어요. (사이트 구조가 바뀐 것 같아요)",1); return; }
    let d=0,e=s+8; for(;e<src.length;e++){ const c=src[e]; if(c==="[") d++; else if(c==="]"){ d--; if(!d) break; } }
    const R=JSON.parse(src.slice(s+8,e+1));

    say(`${day} 사진 목록을 읽는 중…`);
    const r=await fetch("/api/state?day="+day,{cache:"no-store"});
    if(!r.ok){ say("사이트에 로그인한 뒤 다시 눌러 주세요.",1); return; }
    const st=await r.json();

    // 칸(항목-대책)마다 가장 최근에 올린 사진 1장
    const pick={};
    (st.photos||[]).forEach(p=>{
      const m=/^(\d+)-(\d+)$/.exec(p.k||""); if(!m) return;
      const i=+m[1], j=+m[2]; if(!R[i] || R[i][3+j]==null) return;
      if(!pick[p.k] || String(p.at)>String(pick[p.k].at)) pick[p.k]={...p,i,j};
    });

    const norm=t=>String(t||"").replace(/\s+/g,"");
    const id=day+"/"+Date.now();
    let want=null, got=false, done=null;
    const onMsg=ev=>{
      if(ev.origin!==APP || !ev.data || ev.data.id!==id) return;
      if(ev.data.type==="sc-want") want=ev.data;
      if(ev.data.type==="sc-got") got=true;
      if(ev.data.type==="sc-done") done=ev.data;
    };
    window.addEventListener("message",onMsg);
    // 앱 창이 다 열릴 때까지 같은 내용을 되풀이해 보내고, 답이 오면 멈춘다
    const ask=async(msg,ok,sec)=>{ const t0=Date.now();
      while(!ok()){ if(w.closed) throw new Error("점검표 앱 창이 닫혔어요.");
        if(Date.now()-t0>sec*1000) throw new Error("점검표 앱이 응답하지 않아요. 앱을 새로 고친 뒤 다시 해 주세요.");
        try{ w.postMessage(msg, APP); }catch(err){}
        await new Promise(r=>setTimeout(r,700)); } };
    try{
      say("점검표 앱이 열리기를 기다리는 중…");
      await ask({type:"sc-hello", id, day}, ()=>want, 45);
      if(want.error){ say("점검표 앱: "+want.error,1); return; }
      const risks=new Set((want.risks||[]).map(norm));
      const list=Object.values(pick).filter(p=>risks.has(norm(R[p.i][2])));

      const shrink=blob=>new Promise((res,rej)=>{
        const u=URL.createObjectURL(blob), img=new Image();
        img.onload=()=>{ const max=1600, k=Math.min(1,max/Math.max(img.width,img.height));
          const c=document.createElement("canvas"); c.width=Math.round(img.width*k); c.height=Math.round(img.height*k);
          c.getContext("2d").drawImage(img,0,0,c.width,c.height); URL.revokeObjectURL(u); res(c.toDataURL("image/jpeg",0.82)); };
        img.onerror=()=>{ URL.revokeObjectURL(u); rej(new Error("img")); };
        img.src=u;
      });
      const items=[];
      for(let n=0;n<list.length;n++){
        const p=list[n]; say(`사진 받는 중… ${n+1}/${list.length}`);
        try{
          const b=await fetch("/photo/"+encodeURIComponent(p.file)); if(!b.ok) continue;
          items.push({risk:R[p.i][2], j:p.j, no:p.i+1, name:p.name||"", at:p.at||"", data:await shrink(await b.blob())});
        }catch(err){}
      }
      say(`점검표 앱으로 보내는 중… (${items.length}장)`);
      await ask({type:"sc-site-photos", id, day, items}, ()=>got||done, 30);
      const t0=Date.now(); while(!done && Date.now()-t0<60000 && !w.closed) await new Promise(r=>setTimeout(r,300));
      const x=done;
      if(!x) say("점검표 앱에서 결과를 받지 못했어요. 앱 화면을 확인해 주세요.",1);
      else say(x.error ? "점검표 앱: "+x.error :
        (x.added ? `점검표 앱 ${day}에 사진 ${x.added}장을 넣었어요.` : `${day}에는 점검표 항목에 넣을 사이트 사진이 없어요.`)
        +(x.kept?`\n이미 사진이 있던 ${x.kept}칸은 그대로 두었어요.`:""),1);
    }finally{ window.removeEventListener("message",onMsg); }
  }catch(err){
    say("사진을 가져오지 못했어요: "+(err&&err.message||err),1);
  }
})();
