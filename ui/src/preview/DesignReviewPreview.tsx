import { showMessageDialog } from '../components/MessageDialog.tsx';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DesignReviewCard, type DesignAnswer } from '../components/DesignReviewCard';
import '../styles/prototype.css';
import '../styles/tokens.css';
import '../styles/app.css';
const q = new URLSearchParams(location.search);
const theme = q.get('theme') === 'dark' ? 'dark' : 'light';
document.documentElement.style.colorScheme = theme;
const state = q.get('state');
const screens = ['North Beach','Marina Pier'].map((name,i)=>({name,variants:['Light','Dark'].map(label=>({label,url:'/src/preview/tides/'+i+'-'+label+'.png'}))}));
function Preview(){
  const [answer, setAnswer] = useState<DesignAnswer | undefined>(state==='approved'?{kind:'approved'}:state==='returned'?{kind:'returned',note:'Keep the tide labels visible when I switch stations.'}:state==='discuss'?{kind:'discuss'}:undefined);
  return <main className="kestrel" style={{background:'var(--s-bg)',padding:'32px 16px',overflow:'auto'}}><div style={{maxWidth:720,margin:'auto'}}><DesignReviewCard title="Tide journal" designer="Coastal station view" model="Codex · gpt-6.2-astra" tokens={18420} canApprove={state!=='missing'} screens={state==='missing'||state==='missing-live'?[]:screens} unavailable={'The designer ran on a computer without a screen.'+(state==='missing'?' Open the designer’s session to see it.':'')} previewUrl={state==='missing'?undefined:'/src/preview/tides/index.html?theme='+theme} paused={state==='paused'} initialNote={state==='note'} initialVariant={theme==='dark'?1:0} answer={answer} onAnswer={setAnswer} openDesigner={()=>void showMessageDialog({message:'Coastal station view',detail:'Sample designer conversation',buttons:['Close']})}/></div></main>;
}
createRoot(document.getElementById('root')!).render(<Preview/>);
