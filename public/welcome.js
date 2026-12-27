import { anatomy } from './anatomy.js';
import { h, icon, brand, vector, seg } from './ui.js';

// Strip one-use credentials before navigation. Never redeem a link without a button press.
export function takeInvite() {
  if (!location.hash.startsWith('#pair=')) return null;
  const code = location.hash.slice(6);
  history.replaceState(history.state, '', location.pathname + location.search);
  return /^\d{8}$/.test(code) ? code : '';
}

const goals = {strength:'Build strength', consistency:'Build a habit', conditioning:'Improve conditioning'};
const levels = {new:'New to lifting', regular:'Regular lifter', advanced:'Experienced lifter'};
const gear = {full:'Tonal or cables + bench', noBench:'Tonal or cables, no bench', bodyweight:'Bodyweight only'};
export function profileSummary(p) {
  return [goals[p.goal], levels[p.experience], p.minutes + ' min', gear[p.equipment]].join(' · ');
}

const primary = (label, onclick, glyph='arrow') => h('button', {class:'btn primary wide-action', onclick, type:onclick?'button':'submit'}, label, icon(glyph));
const secondary = (text, onclick) => h('button', {class:'quiet-action',type:'button',onclick},text);
const note = text => h('p',{class:'small dim'},text);

// Pairing and profile writes can finish after a navigation. Protect the
// submitted choices until the server answers. A local download can be left.
function pending(scope, submit, message) {
  const enabled = [...scope.querySelectorAll('input:enabled,select:enabled,button:enabled')];
  const nodes = [...submit.childNodes];
  const progress = h('span',{role:'status',class:'visually-hidden'},message);
  scope.before(progress);
  scope.setAttribute('aria-busy','true');
  enabled.forEach(field => { field.disabled = true; });
  submit.textContent = message;
  return () => {
    progress.remove();
    scope.removeAttribute('aria-busy');
    enabled.forEach(field => { field.disabled = false; });
    submit.replaceChildren(...nodes);
  };
}

export function profileForm(initial, save, label='Save preferences', review) {
  const field = (text, key, options) => h('label',{class:'field'},h('span',{},text),
    h('select',{name:key}, Object.entries(options).map(([value,title]) =>
      h('option',{value, selected:String(initial[key])===value},title))));
  const issue = h('p',{class:'small warn',role:'alert'});
  const submit = primary(label);
  let outdated = false;
  const form = h('form', {class:'profile-form', onsubmit:async e => {
    e.preventDefault();
    if (submit.disabled) return;
    const body = Object.fromEntries(new FormData(form));
    body.minutes = Number(body.minutes);
    const dialog = form.closest('[role=dialog]');
    const restore = pending(dialog || form, submit, outdated ? 'Loading preferences…' : dialog ? 'Saving preferences…' : 'Loading plan…');
    issue.textContent = '';
    try {
      if (outdated) await review(form);
      else await save(body, form);
    } catch (err) {
      issue.textContent = err.message;
      if (review && err.status===412) outdated=true;
    } finally {
      restore();
      if (outdated && form.isConnected) {
        for (const field of form.querySelectorAll('select')) field.disabled=true;
        submit.textContent='Review latest';
        submit.focus();
      }
    }
  }},field('Main goal','goal',goals),field('Experience','experience',levels),
  field('Usual workout','minutes',{20:'20 minutes',45:'45 minutes',60:'60 minutes'}),
  field('Equipment','equipment',gear),issue,submit);
  return form;
}

// Practice data lives only in this view. No personal workouts or equipment needed.
const samples = {
  20: {title:'Legs & chest', count:3, rest:90, moves:[
    ['Neutral Grip Deadlift','Hamstrings & glutes',['hamstring','gluteal'],45,8],
    ['Incline Chest Press','Chest',['chest'],30,10]]},
  45: {title:'Biceps & triceps', count:7, rest:45, moves:[
    ['Incline Biceps Curl','Biceps',['biceps'],15,10],
    ['Triceps Extension','Triceps',['triceps'],20,10]]},
  60: {title:'Biceps & back', count:9, rest:45, moves:[
    ['Incline Biceps Curl','Biceps',['biceps'],15,10],
    ['Chest Supported Reverse Fly','Back & shoulders',['upper-back','deltoids'],20,10]]},
};
function diagram(minutes, which) {
  const plan = samples[minutes];
  const exercise = plan.moves[which];
  const targets = exercise ? exercise[2] : plan.moves.flatMap(m => m[2]);
  const name = exercise ? exercise[1] : plan.title;
  const paths = Object.entries(anatomy).map(([key,data]) =>
    vector('path',{d:data.join(' '), class:targets.includes(key)?'active':'base'}));
  return h('figure',{class:'practice-art'},
    h('div',{class:'row between eyebrow'}, exercise?'This move':'Sample moves',h('strong',{},'Target muscles')),
    h('div',{class:'art'},
      vector('svg',{class:'crosshair',viewBox:'0 0 400 400',preserveAspectRatio:'none',stroke:'currentColor','stroke-width':'.8',fill:'none','aria-hidden':true},
        [vector('path',{opacity:'.35',d:'M200 30v340 M18 200h364','stroke-dasharray':'3 5'}),
          vector('path',{d:'M9 200h14m-7-7v14m361-7h14m-7-7v14M193 30h14m-7-7v14m-7 333h14m-7-7v14'})]),
      vector('svg',{class:'target-body',viewBox:'0 0 1448 1448',role:'img','aria-label':'Highlighted muscles for '+name},paths)),
    h('figcaption',{},name,h('span',{},exercise?'Move '+(which+1)+' of 2':minutes+' min plan')));
}

function stepper(weight, value) {
  const label = weight?'Weight · lb':'Reps';
  const input = h('input',{type:'number',inputmode:weight?'decimal':'numeric',step:weight?0.5:1,
    id:weight?'pounds':'reps',min:weight?0:1,max:weight?1000:500,value,required:true,'aria-describedby':'practice-issue'});
  const step = n => h('button',{type:'button','aria-label':(n<0?'Decrease ':'Increase ')+label,onclick:() => {
    input.value = Math.max(+input.min,Math.min(+input.max,(input.valueAsNumber || 0)+n*Number(input.step)));
  }},n<0?'−':'+');
  return h('div',{},h('label',{class:'eyebrow',for:input.id},label), h('div',{class:'stepper'},step(-1),input,step(1)));
}

const heading = (label,title) => h('div',{class:'intro-title'},h('div',{class:'eyebrow'},label),h('h1',{tabindex:-1},title));
const back = (text,onclick) => h('button',{class:'go-back',type:'button',onclick},icon('back'),text);

export function onboarding(view, {code, login, local, existing=false, returnToLog=null}) {
  let minutes=20, values, until, timer;
  function display(visual, children, style='', restore) {
    clearInterval(timer);
    view.dataset.tab = 'welcome';
    const stage = h('section',{class:'stage '+style},visual,h('div',{class:'intro-content'},children));
    const [section, reminder] = {
      'welcome-start':['Welcome','Local and paired logs keep separate histories.'],
      pairing:['Private log','Only pair devices you trust.'],
      'local-setup':['Browser log','Stored in this browser.']
    }[style] || ['Sample workout','Sample only · Nothing saved'];
    view.replaceChildren(
      h('header',{class:'row between'},brand(),h('span',{class:'eyebrow'},section)),
      stage,
      h('footer',{class:'row between'},h('span',{},reminder),
        ['practice','review','finish'].includes(style) && secondary('Start over',welcome)));
    if (!restore) window.scrollTo(0,0);
    stage.querySelector(restore || 'h1')?.focus({preventScroll:true});
  }

  function welcome() {
    const choice = (id,label,detail,onclick) => h('button',{
      class:'log-choice',type:'button',onclick,'aria-label':label,'aria-describedby':id
    },h('span',{},label,h('small',{id},detail)),icon('arrow'));
    display(diagram(minutes),[
      heading('Your workouts','How do you want to start?'),
      h('div',{class:'log-choices'},
        choice('pair-detail','Use my existing log','Sync across devices with a QR code or eight digits.',()=>pair(welcome)),
        existing ? choice('local-detail','Open browser log','Continue your workouts in this browser.',resume)
          : choice('local-detail','Start fresh','Keep your workouts in this browser only.',()=>personalize(welcome)),
        choice('sample-detail','Try a sample workout','Practice two sets without saving anything.',()=>start()))
    ],'welcome-start');
  }
  async function resume(event) {
    const button = event.currentTarget;
    if (button.disabled) return;
    const notice = h('p',{class:'small dim',role:'status'},'Opening browser log…');
    const panel = button.closest('.intro-content');
    panel.querySelector('[role=status]')?.remove();
    panel.append(notice);
    button.disabled=true;
    try { await local(undefined,button); }
    catch(err) { notice.className='warn small'; notice.textContent=err.message; }
    finally { button.disabled=false; }
  }
  function start(restore) {
    const plan = samples[minutes];
    values = plan.moves.map(m => m.slice(-2));
    const duration = seg([20,45,60].map(m=>[m,m+' min']),minutes,m=>{
      minutes=m;
      start('.seg [aria-pressed=true]');
    });
    duration.setAttribute('aria-label','Workout length');
    display(diagram(minutes),[
      back('Back',welcome),
      heading('Choose a duration','How much time do you have?'),duration,
      h('div',{class:'practice-list'},h('div',{class:'eyebrow'},'Practice 2 of '+plan.count+' exercises'),
        plan.moves.map(([name],i)=>h('div',{class:'practice-move'},h('span',{class:'letter'},i?'B':'A'),name))),
      h('p',{class:'dim'},'Try two sets with sample numbers. No equipment or account needed.'),
      primary('Try a sample set',()=>practice(0))
    ],'',restore);
  }

  function practice(index, edit=false) {
    const pair = samples[minutes].moves;
    const error = h('p',{class:'small warn',role:'alert',id:'practice-issue'});
    const form = h('form',{class:'practice-form',novalidate:true,onsubmit:e=>{
      e.preventDefault();
      const [weight,reps] = [...form.querySelectorAll('input')];
      if (!weight.checkValidity() || !reps.checkValidity()) {
        const issue = !weight.checkValidity()?weight:reps;
        error.textContent = issue===weight?'Enter 0–1,000 lb in half-pound steps.':'Enter 1–500 whole reps.';
        issue.focus();
        return;
      }
      values[index] = [weight.valueAsNumber,reps.valueAsNumber];
      if (!edit && !index) return practice(1);
      if (!edit) until = Date.now()+1000*samples[minutes].rest;
      review();
    }},h('div',{class:'practice-fields'},stepper(true,values[index][0]),stepper(false,values[index][1])),
    error,primary(edit?'Save changes':'Log sample set',null,'check'),
    note(edit?'Only this sample changes.':index?'Next · Rest timer':'Next · '+pair[1][0]));
    display(diagram(minutes,index),[
      h('div',{class:'practice-tools'},back(edit?'Review':index?'First set':'Plan',edit?review:index?()=>practice(0):()=>start()),
        h('div',{class:'trail','aria-hidden':true},h('i',{class:'filled'}),h('i',{class:index?'filled':''}))),
      heading((edit?'Edit set ':'Practice set ')+(index+1)+' of 2',pair[index][0]),
      h('p',{class:'dim'},edit?'Adjust the numbers, then return to your review.':
        index?'First set complete. Log this one to start your rest timer.':'Do one set of each move, then rest. Try adjusting these sample numbers.'),form
    ],'practice');
  }

  function review() {
    const plan = samples[minutes];
    const clock = h('span',{role:'timer','aria-live':'off'});
    const caption = h('div',{class:'eyebrow'},'Rest timer');
    const bar = h('i');
    display(diagram(minutes),[
      heading('Practice round','Both sets logged.'),
      h('div',{class:'practice-rest'},h('div',{},caption,clock),h('div',{class:'timer-bar'},bar)),
      h('div',{class:'practice-list'},h('div',{class:'eyebrow'},'Tap a set to edit'),
        plan.moves.map(([name],i)=>h('button',{class:'practice-move',onclick:()=>practice(i,true)},
          h('span',{},name,h('small',{},values[i][0]+' lb × '+values[i][1]+' reps')),icon('edit')))),
      primary('Finish sample',finish,'check')
    ],'review');
    function tick() {
      const seconds = Math.max(0, Math.ceil((until-Date.now())/1000));
      clock.textContent = Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
      bar.style.transform = 'scaleX('+seconds/plan.rest+')';
      if (!seconds || !clock.isConnected) { clearInterval(timer); caption.textContent='Rest complete'; }
    }
    timer = setInterval(tick,500);
    tick();
  }

  function finish() {
    const volume = values.reduce((s,[lb,reps])=>s+lb*reps,0);
    display(diagram(minutes),[
      heading('Practice complete','Where should your log live?'),
      h('p',{class:'dim'},'You logged two sample sets. They’ll stay out of your workout history.'),
      h('div',{},h('div',{class:'practice-move'},'Reps',h('small',{},values[0][1]+values[1][1]+' total')),
        h('div',{class:'practice-move'},'Sample volume',h('small',{},volume.toLocaleString()+' lb'))),
      h('p',{class:'dim'},'Keep workouts in this browser, or pair with a private log to sync across devices.'),
      h('div',{},primary(existing?'Open browser log':'Start a local log',existing?resume:()=>personalize(finish)),
        secondary('Pair this device',()=>pair(finish)))
    ],'finish');
  }

  function personalize(previous) {
    display(diagram(minutes),[
      back('Back',()=>previous()), heading('This browser only','Make it yours.'),
      note('Workouts stay in this browser. Clearing site data erases them. Pairing later keeps your logs separate.'),
      profileForm({minutes,goal:'strength',experience:'regular',equipment:'full'},local,'See my plan')
    ],'local-setup');
  }

  function pair(previous, preset=null) {
    const compact = text => text.replace(/[\s-]/g,'');
    const digits = h('input',{inputmode:'numeric',pattern:'[0-9]{8}',autocomplete:'one-time-code',
      class:'pair-code',required:true,placeholder:'00000000',value:preset||'',onpaste:e=>{
        if (!e.clipboardData) return;
        e.preventDefault();
        const pasted = compact(e.clipboardData.getData('text'));
        digits.value = /^\d{8}$/.test(pasted) ? pasted : '';
        error.textContent = digits.value ? '' : 'Paste all eight digits of your Lock In code.';
      },oninput:()=>{
        // Shortening the raw input to eight would count separators and hide typos.
        const raw = digits.value, code = compact(raw);
        if (raw !== code) {
          const caret = compact(raw.slice(0,digits.selectionStart)).length;
          digits.value = code;
          digits.setSelectionRange(caret,caret);
        }
        error.textContent = /\D/.test(code) ? 'Use only the eight digits of your code.' :
          code.length > 8 ? 'That code has more than eight digits.' : '';
      }});
    const name = h('input',{maxlength:50,required:true,
      value:/iPhone/.test(navigator.userAgent)?'iPhone':/Mac/.test(navigator.userAgent)?'Mac or iPad':'Browser',
      oninput:()=>name.setCustomValidity(name.value.trim() ? '' : 'Enter a name for this device.')});
    const error = h('p',{class:'warn small',role:'alert'},preset===''?'This link is incomplete. Enter a new eight-digit code.':'');
    const submit = primary(preset?'Confirm pairing':'Pair device');
    const help = h('details',{class:'pair-help'},h('summary',{},'Where do I get a code?',icon('down')),
      h('p',{},h('strong',{},'Your existing log'), 'On a paired device, open Setup → Paired devices → Get pairing code. Request another if yours expires.'),
      h('p',{},h('strong',{},'Your first device'), 'Ask your server owner for a code for your log. If you host Lock In, run ', h('code',{},'node --env-file=.env src/pairing.js'), ' from the app folder on your server.'),
      h('p',{},h('strong',{},'Joining a friend’s server'), 'Ask them to choose Invite someone in Setup. Their device code would open their own history.'));
    display(null,[
      back(returnToLog?'Return to log':'Back',()=>previous()),
      heading('One-time invite','Pair this device'),
      note(preset?'Check the device name, then confirm to open the invited log.':
        'Enter eight digits here or open the QR code with your phone’s camera. Codes work once for five minutes.'),
      note('TestFlight installs the app. Pairing uses a separate code from Lock In.'),
      help,
      h('form',{class:'stack',onsubmit:async e=>{
        e.preventDefault();
        if (submit.disabled) return;
        const restore = pending(submit.closest('.stage'), submit, 'Pairing…');
        error.textContent='';
        try { await login({code:digits.value,name:name.value.trim()}); }
        catch (err) { error.textContent=err.message; }
        finally { restore(); }
        if (error.textContent && digits.isConnected) { digits.focus(); digits.select(); }
      }},h('label',{class:'field'},h('span',{},'One-time code'),digits),
      h('label',{class:'field'},h('span',{},'Device name'),name),
      h('p',{class:'notice small'},'Pair only with your own log or a personal invite. This device can see and edit that log.',
        existing?' Your browser log stays separate.':''),
      error,submit)
    ],'pairing');
  }
  if (code != null || returnToLog) pair(returnToLog || welcome,code);
  else welcome();
}
