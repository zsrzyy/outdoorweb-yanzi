/* 纯视觉增强：等高线背景场 + 建议卡光斑跟随（不动任何功能逻辑） */
(function(){
  /* 1) 等高线场：户外地形图意象，暗部几不可察 */
  var topo = document.createElement('div');
  topo.className = 'topo-bg';
  topo.setAttribute('aria-hidden','true');
  topo.innerHTML =
    '<svg width="100%" height="100%" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" fill="none" xmlns="http://www.w3.org/2000/svg">'+
    '<path d="M-40 150 C160 90 300 210 480 150 S820 80 1000 150 S1320 220 1480 140" stroke="#9FC3AB" stroke-opacity=".07" stroke-width="1.3"/>'+
    '<path d="M-40 250 C180 200 340 320 540 260 S900 190 1080 260 S1360 320 1480 250" stroke="#9FC3AB" stroke-opacity=".055" stroke-width="1.3"/>'+
    '<path d="M-40 360 C200 320 380 430 600 370 S980 300 1160 370 S1380 430 1480 360" stroke="#9FC3AB" stroke-opacity=".045" stroke-width="1.3"/>'+
    '<path d="M-40 480 C220 440 420 550 660 490 S1040 420 1220 490 S1400 550 1480 480" stroke="#9FC3AB" stroke-opacity=".035" stroke-width="1.3"/>'+
    '<path d="M-40 620 C240 580 460 690 720 630 S1100 560 1280 630 S1420 690 1480 620" stroke="#9FC3AB" stroke-opacity=".03" stroke-width="1.3"/>'+
    '<path d="M1120 120 c50 -26 112 -10 122 34 c10 46 -52 78 -112 66 c-52 -11 -66 -84 -10 -100z" stroke="#E8703A" stroke-opacity=".08" stroke-width="1.4"/>'+
    '<path d="M1060 170 c-16 40 10 84 56 92" stroke="#E8703A" stroke-opacity=".05" stroke-width="1.3"/>'+
    '<path d="M240 700 c40 -20 92 -6 100 32 c8 40 -44 66 -96 56 c-46 -9 -58 -68 -4 -88z" stroke="#9FC3AB" stroke-opacity=".05" stroke-width="1.4"/>'+
    '</svg>';
  var mainEl = document.querySelector('.main');
  if(mainEl){ mainEl.insertBefore(topo, mainEl.firstChild); }

  /* 2) 建议卡光斑跟随（仅精确指针设备） */
  if(window.matchMedia && matchMedia('(hover:hover) and (pointer:fine)').matches){
    document.addEventListener('pointermove', function(e){
      var card = e.target && e.target.closest ? e.target.closest('.faq-card') : null;
      if(!card) return;
      var r = card.getBoundingClientRect();
      card.style.setProperty('--mx', (e.clientX - r.left).toFixed(1) + 'px');
      card.style.setProperty('--my', (e.clientY - r.top).toFixed(1) + 'px');
    }, { passive:true });
  }
})();
