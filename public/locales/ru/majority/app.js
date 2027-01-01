import { $, $$, api, escape, action, share, storage } from '/locales/ru/shared/ui.js';
import {validId,resolveQuestion,readPredictions,savePrediction,predictionFor,predictionKey} from '/locales/ru/shared/majority-state.js';

export async function mount() {
  let data=await load();
  let selected=resolveQuestion(new URLSearchParams(location.search).get('q'),data.questions,data.legacyIds);
  let forecasts=readPredictions(storage.get(predictionKey));
  const hasLegacyForecast=data.legacyIds.some((_,index)=>storage.get(`prediction:${index}`)!==null);
  // Preserve the exact pending choice across reloads in this tab, not across browser sessions.
  const uncertain=new Map();
  const pendingKey=id=>`minute:majority-pending:${id}`;
  function remember(q,choice){
    const intent={revision:q.revision,choice};
    uncertain.set(q.id,intent);
    try{sessionStorage.setItem(pendingKey(q.id),JSON.stringify(intent));}catch{/* In-memory fallback. */}
  }
  function forget(id){
    uncertain.delete(id);
    try{sessionStorage.removeItem(pendingKey(id));}catch{/* In-memory state is still cleared. */}
  }
  for(const q of data.questions){
    try{
      const intent=JSON.parse(sessionStorage.getItem(pendingKey(q.id)));
      if(intent?.revision===q.revision&&(intent.choice===0||intent.choice===1)&&q.choice===null)uncertain.set(q.id,intent);
      else forget(q.id);
    }catch{/* Storage is optional; the server remains authoritative. */}
  }
  function reconcile(){
    for(const [id,intent] of uncertain){
      const row=data.questions.find(q=>q.id===id);
      if(!row||row.choice!==null||row.revision!==intent.revision)forget(id);
    }
  }
  let legacyNotice=hasLegacyForecast&&!storage.get('majority-legacy-notice-dismissed',false),busy=false;

  async function load(){
    const result=await api('/api/majority');
    if(!Array.isArray(result.legacyIds)||!result.questions?.length||!result.questions.every(q=>q&&validId(q.id)&&Number.isSafeInteger(q.revision)&&Array.isArray(q.counts)&&q.counts.length===2&&q.counts.every(n=>Number.isSafeInteger(n)&&n>=0)&&Number.isSafeInteger(q.counts[0]+q.counts[1])&&(q.choice===null||((q.choice==='0'||q.choice==='1')&&q.counts[Number(q.choice)]>0))))throw new Error('Сервер обновляется. Перезагрузите страницу через минуту.');
    return result;
  }
  function navigate(id){selected=id;history.replaceState(null,'',`?q=${encodeURIComponent(id)}`);render();}
  function focusPendingChoice(){
    if(document.activeElement!==document.body)return;
    const pending=uncertain.get(selected);
    if(pending)$(`.choice[data-index="${pending.choice}"]:enabled`)?.focus();
  }
  function render(){
    const index=data.questions.findIndex(q=>q.id===selected),q=data.questions[index];
    if(!q){
      $('#app').innerHTML='<div class="narrow panel stack"><h2>Этот вопрос больше недоступен</h2><p>Старая ссылка не перенаправлена на другой вопрос. Сохранённые ответы остаются в истории сервера.</p><button id="restart">Выбрать доступный вопрос</button></div>';
      action($('#restart'),()=>navigate(data.questions[0].id));return;
    }
    const answered=q.choice!==null,total=q.counts.reduce((a,b)=>a+b,0),shown=q.answerSnapshot??q,prediction=predictionFor(forecasts,q);
    const pending=uncertain.get(q.id);
    const recovery=pending?`<div class="note" role="alert"><p id="pending-choice-message">Ответ не подтверждён. Проверьте ответ или повторите только тот же выбор.</p><p id="pending-choice"><strong>${escape(shown.options[pending.choice])}</strong></p><button id="check-answer" class="secondary">Проверить ответ</button></div>`:'';
    const notices=`${recovery}${legacyNotice?'<div class="note"><p>Старые прогнозы сохранены на устройстве, но не привязаны к новым ID: их версию нельзя подтвердить. Сделайте новый прогноз.</p><button id="dismiss-legacy" class="text-button">Понятно</button></div>':''}${data.unassignedLegacy?'<p class="note">Часть старых ответов не удалось однозначно сопоставить. Они сохранены без изменения и не добавлены к другим вопросам.</p>':''}${q.answerSnapshot?'<p class="note">Формулировка обновилась. Здесь показан вопрос, на который вы отвечали; ваш голос сохранён.</p>':''}`;
    $('#app').innerHTML=`<div class="narrow">${notices}<div class="panel question-box" aria-busy="${busy}"><div class="row between"><span class="question-number">ВОПРОС ${String(index+1).padStart(2,'0')} / ${data.questions.length}</span><span class="pill">${total===0?'Пока нет ответов.':`${total} ответов`}</span></div><h2>${escape(shown.question)}</h2>${!answered?`<div class="stack"><p class="small muted">Сначала угадай, что выберет большинство. Затем ответь за себя.</p><div class="row tabs">${shown.options.map((option,i)=>`<button class="prediction secondary" data-index="${i}" aria-pressed="${prediction===i}">${escape(option)}</button>`).join('')}</div><div class="divider"></div><p class="small muted">А твой выбор?</p><div class="choice-grid">${shown.options.map((option,i)=>`<button class="choice" data-index="${i}">${escape(option)}</button>`).join('')}</div></div>`:`<div class="stack"><p class="note">${q.counts[0]===q.counts[1]?'Пока ничья.':Number(q.choice)===(q.counts[0]>q.counts[1]?0:1)?'Ты на стороне большинства.':'У тебя своя позиция.'}${prediction!==null?` ${q.counts[0]===q.counts[1]?'':prediction===(q.counts[0]>q.counts[1]?0:1)?'Прогноз совпал!':'Большинство удивило.'}`:''}</p><div>${shown.options.map((option,i)=>`<div class="result-line"><div class="row"><span>${escape(option)} ${Number(q.choice)===i?'✓':''}</span><strong>${total?Math.round(q.counts[i]/total*100):0}%</strong></div><progress max="${Math.max(1,total)}" value="${q.counts[i]}" aria-label="${escape(option)}"></progress></div>`).join('')}</div><button class="secondary" id="share">Спросить друзей ↗</button></div>`}<div class="row between question-footer"><button id="prev" class="text-button" ${index===0?'disabled':''}>← Предыдущий</button><button id="next" class="text-button">${index===data.questions.length-1?'К первому':'Следующий'} →</button></div></div><p class="small muted section-gap">Только реальные ответы посетителей. Голос сохраняется за этим браузером.</p></div>`;
    $$('.prediction').forEach(button=>action(button,()=>{
      forecasts=savePrediction(forecasts,q.id,q.revision,Number(button.dataset.index));storage.set(predictionKey,forecasts);render();
    }));
    $$('.choice').forEach(button=>action(button,async()=>{
      if(busy)return;
      const choice=Number(button.dataset.index),pending=uncertain.get(q.id);
      if(pending&&pending.choice!==choice)return;
      remember(q,choice);busy=true;render();
      try{
        await api('/api/majority',{id:q.id,revision:q.revision,choice});
        data=await load();reconcile();
      }catch(error){
        // An empty read is not proof that an interrupted POST cannot still commit.
        try{data=await load();reconcile();}catch{throw new Error('Ответ не подтверждён. Проверьте соединение и повторите тот же выбор после обновления страницы.');}
        const row=data.questions.find(row=>row.id===q.id);
        if(row?.choice!==String(choice)){
          if(!pending&&[400,404,409].includes(error.status))forget(q.id);
          throw error;
        }
      }finally{busy=false;render();focusPendingChoice();}
    }));
    action($('#prev'),()=>navigate(data.questions[index-1].id));
    action($('#next'),()=>navigate(data.questions[(index+1)%data.questions.length].id));
    if($('#share'))action($('#share'),()=>share(`${location.origin}/majority/?q=${q.id}`,'Как все',shown.question));
    if($('#dismiss-legacy'))action($('#dismiss-legacy'),()=>{legacyNotice=false;storage.set('majority-legacy-notice-dismissed',true);render();});
    if($('#check-answer'))action($('#check-answer'),async()=>{
      busy=true;render();
      try{data=await load();reconcile();}finally{busy=false;render();focusPendingChoice();}
    });
    if(pending){
      $$('.choice,.prediction').forEach(button=>{
        if(button.classList.contains('prediction')||Number(button.dataset.index)!==pending.choice){
          button.disabled=true;button.dataset.lock='true';
        }else{
          button.setAttribute('aria-describedby','pending-choice-message pending-choice');
        }
      });
    }
    if(busy)$$('button',$('#app')).forEach(button=>button.disabled=true);
  }
  render();
}
