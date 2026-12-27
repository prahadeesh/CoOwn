// Run after docker compose up: node tests/smoke.mjs
import assert from 'node:assert/strict';
const root=process.env.COOWN_API||'http://localhost:3001';
const tag=Date.now();
async function call(url,method='GET',body,token){const r=await fetch(root+url,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(method==='POST'?{'Idempotency-Key':crypto.randomUUID()}: {})},body:body===undefined?undefined:JSON.stringify(body)});const v=await r.json();if(!r.ok)throw Error(`${method} ${url}: ${JSON.stringify(v)}`);return v}
const [a,b]=await Promise.all(['Alice','Bob'].map(name=>call('/auth/register','POST',{name,email:`${name.toLowerCase()}${tag}@example.test`,password:'test-password-123'})));
const pa=await call('/properties','POST',{name:'Smoke test property',location:'Local',value:300000,currency:'EUR',owners:[{user_id:a.user.id,bps:5000},{user_id:b.user.id,bps:5000}],quorum:1},a.token);
async function submit(type,payload){return call(`/properties/${pa.id}/requests`,'POST',{type,payload},a.token)}
async function approve(req){return call(`/requests/${req.id}/vote`,'POST',{decision:'approve'},b.token)}
const inst=await submit('installment',{label:'January',due:'2027-01-10',amount:200});assert.equal((await approve(inst)).status,'applied');
const inst2=await submit('installment',{label:'February',due:'2027-02-10',amount:200});assert.equal((await approve(inst2)).status,'applied');
let d=await call(`/properties/${pa.id}`,'GET',undefined,a.token);assert.equal(d.obligations.length,4);assert.equal(d.obligations.reduce((n,o)=>n+Number(o.amount),0),40000);
const payment=await submit('payment',{payer:a.user.id,beneficiary:b.user.id,amount:72,ref:'SMOKE-'+tag,paid_at:'2027-01-01'});assert.equal((await approve(payment)).status,'applied');
d=await call(`/properties/${pa.id}`,'GET',undefined,a.token);const pay=d.payments.find(p=>p.ref==='SMOKE-'+tag);assert.equal(Number(pay.amount),7200);
const allocation=await submit('allocation',{payment:pay.id,lines:[{installment:d.installments[0].id,amount:30},{installment:d.installments[1].id,amount:42}]});assert.equal((await approve(allocation)).status,'applied');
d=await call(`/properties/${pa.id}`,'GET',undefined,a.token);assert.deepEqual(d.installments.map(i=>Number(i.allocated)).sort((x,y)=>x-y),[3000,4200]);
const reimbursement=await submit('reimbursement',{debtor:b.user.id,creditor:a.user.id,amount:30,ref:'R-'+tag,paid_at:'2027-01-02'});assert.equal((await approve(reimbursement)).status,'applied');
d=await call(`/properties/${pa.id}`,'GET',undefined,a.token);const rep=d.reimbursements.find(x=>x.ref==='R-'+tag);assert.equal(Number(rep.amount),3000);
const correction=await submit('correction',{kind:'reimbursement',original:rep.id,amount:20,ref:'R-'+tag,paid_at:'2027-01-02'});assert.equal((await approve(correction)).status,'applied');
d=await call(`/properties/${pa.id}`,'GET',undefined,a.token);assert.equal(d.reimbursements.reduce((n,x)=>n+Number(x.amount),0),2000);
const report=await call(`/properties/${pa.id}/report?from=2027-01-01&to=2027-01-31&asof=2027-02-28`,'GET',undefined,a.token);assert.equal(report.rows.length,2);
const pending=await submit('payment',{payer:a.user.id,beneficiary:b.user.id,amount:5,ref:'REJECT-'+tag,paid_at:'2027-01-03'});assert.equal((await call(`/requests/${pending.id}/vote`,'POST',{decision:'reject',reason:'Test rejection'},b.token)).status,'rejected');
console.log('PASS: registration, property, historical obligations, independent approval, split allocation, reimbursement correction, reporting and rejection');
