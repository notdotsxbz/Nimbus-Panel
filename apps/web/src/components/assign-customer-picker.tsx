"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Customer={_id:string;username:string;email:string};
type CustomerPage={items:Customer[];page:number;hasMore:boolean};

/** Mounted only inside the open assignment wizard. Selection is deliberately
 * independent of the search and pagination, so typing never changes ownership. */
export function AssignCustomerPicker({disabled=false}:{disabled?:boolean}) {
  const [query,setQuery]=useState("");
  const [request,setRequest]=useState({query:"",page:1});
  const [result,setResult]=useState<CustomerPage|null>(null);
  const [selected,setSelected]=useState<Customer|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [retry,setRetry]=useState(0);

  useEffect(()=>{
    if(query.trim()===request.query)return;
    const timer=setTimeout(()=>setRequest({query:query.trim(),page:1}),300);
    return()=>clearTimeout(timer);
  },[query,request.query]);

  useEffect(()=>{
    let active=true;
    setLoading(true);setError("");setResult(null);
    api.get<CustomerPage>(`/users/assignable?q=${encodeURIComponent(request.query)}&page=${request.page}`)
      .then(data=>{if(active)setResult(data);})
      .catch(err=>{if(active)setError(err instanceof Error?err.message:"Could not load customers");})
      .finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[request,retry]);

  const pending=query.trim()!==request.query||loading||(!error&&result?.page!==request.page);
  const matches=!pending&&!error?result?.items??[]:[];
  const options=selected&&!matches.some(customer=>customer._id===selected._id)?[selected,...matches]:matches;

  return <div className="col-span-2 space-y-2">
    <label htmlFor="s-customer-search" className="label">Find a customer</label>
    <div className="flex gap-2">
      <input id="s-customer-search" type="search" className="input min-w-0 flex-1" placeholder="Search username or email…" value={query} maxLength={150}
        disabled={disabled} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault();}}/>
      {query&&<button type="button" className="btn-ghost" disabled={disabled} onClick={()=>setQuery("")}>Clear</button>}
    </div>
    <label className="label" htmlFor="s-owner">Customer</label>
    <select id="s-owner" name="ownerId" required className="input w-full" value={selected?._id??""} disabled={disabled}
      onChange={e=>setSelected(options.find(customer=>customer._id===e.target.value)??null)}>
      <option value="">Select customer…</option>
      {options.map(customer=><option key={customer._id} value={customer._id}>{customer.username} · {customer.email}</option>)}
    </select>
    {selected&&<p className="break-all text-xs text-muted">Selected: {selected.username} ({selected.email})</p>}
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
      <span role="status" aria-live="polite">{pending?"Searching customers…":error?"Customer search unavailable":matches.length?`${matches.length} customers · Page ${request.page}`:"No matching customers"}</span>
      <div className="flex gap-1">
        <button type="button" className="btn-ghost !px-2 !py-1" disabled={disabled||pending||request.page===1} onClick={()=>setRequest(r=>({...r,page:r.page-1}))}>Previous</button>
        <button type="button" className="btn-ghost !px-2 !py-1" disabled={disabled||pending||!result?.hasMore} onClick={()=>setRequest(r=>({...r,page:r.page+1}))}>Next</button>
      </div>
    </div>
    {!pending&&error&&<div className="flex items-center gap-2"><p role="alert" className="text-xs text-red-300">{error}</p><button type="button" className="btn-ghost text-xs" disabled={disabled} onClick={()=>setRetry(n=>n+1)}>Retry</button></div>}
  </div>;
}
