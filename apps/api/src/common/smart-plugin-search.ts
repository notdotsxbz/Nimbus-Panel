import { smartSearch } from "@nimbus/shared";

type Hit = {project_id:string;slug?:string;title?:string;description?:string;downloads?:number;icon_url?:string;author?:string;categories?:string[]};
type Page = {hits?:Hit[];total_hits?:number};
type FetchPage = (params:{query:string;limit:number;offset:number;index?:string}, fallback?:boolean)=>Promise<Page>;
const fields = (hit:Hit) => [hit.title,hit.slug,hit.author,...(hit.categories??[]),hit.description];

/** Keep Modrinth authoritative; use a bounded compatible-catalog fallback for typos. */
export async function smartPluginSearch(query:string, limit:number, offset:number, fetchPage:FetchPage) {
  const q = query.trim().slice(0,100);
  const page = await fetchPage({query:q,limit,offset});
  const hits = Array.isArray(page.hits)?page.hits:[];
  const total = Math.max(0,Number(page.total_hits)||0);
  if(!q||total||hits.length) return {hits:smartSearch(hits,q,fields,{preserveAll:true}),total:Math.max(total,hits.length)};
  // Only on a genuine zero-result query, never on a failed upstream request.
  // A single additional request, still scoped to the original compatibility facets.
  try {
    const popular = await fetchPage({query:"",limit:100,offset:0,index:"downloads"},true);
    const matches=smartSearch(Array.isArray(popular.hits)?popular.hits:[],q,fields);
    return {hits:matches.slice(offset,offset+limit),total:matches.length};
  } catch { return {hits:[],total:0}; }
}
