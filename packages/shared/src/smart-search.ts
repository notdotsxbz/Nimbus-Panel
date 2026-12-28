/** Small, dependency-free search ranker for already-authorized records. */
const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
const words = (value: string) => value.match(/[\p{L}\p{N}]+/gu) ?? [];
const MAX_QUERY = 150;
const MAX_FUZZY_ROWS = 5000;

function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({length:b.length+1}, (_,i)=>i), before = prev;
  for (let i=1;i<=a.length;i++) {
    const row = [i];
    for (let j=1;j<=b.length;j++) {
      row[j] = Math.min(row[j-1]+1,prev[j]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));
      if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1]) row[j]=Math.min(row[j],before[j-2]+1);
    }
    if(Math.min(...row)>max) return max+1;
    before=prev;prev=row;
  }
  return prev[b.length];
}
export interface SmartSearchOptions { preserveAll?: boolean }
/** Exact > prefix > substring > typo. Multi-word queries require every term. */
export function smartSearch<T>(
  rows: readonly T[], query: string, fieldsOf: (row: T) => readonly unknown[], options: SmartSearchOptions = {},
): T[] {
  const q = normalize(query.slice(0,MAX_QUERY));
  if (!q) return [...rows];
  const terms = [...new Set(words(q))].slice(0,16);
  const fuzzy = rows.length <= MAX_FUZZY_ROWS;
  let budget = 2_000_000;
  const ranked: {row:T;score:number;index:number}[] = [];
  rows.forEach((row,index)=>{
    const raw = fieldsOf(row).slice(0,12).filter((v):v is string=>typeof v==="string").map(v=>v.slice(0,2000));
    const fields = raw.map(normalize);
    let score=0;
    for(let i=0;i<fields.length;i++){
      const field=fields[i], weight=Math.max(0,12-i);
      score=Math.max(score,field===q?1000+weight:field.startsWith(q)?800+weight:field.includes(q)?600+weight:0);
    }
    if(!score && terms.length && !/^[^\p{L}\p{N}]+$/u.test(q)){
      const tokens = [...new Set(raw.flatMap(v=>[...words(normalize(v)),...words(normalize(v.replace(/([a-z0-9])([A-Z])/g,"$1 $2")))]))].slice(0,96);
      let sum=0;
      for(const term of terms){
        let best=0;
        for(const token of tokens){
          if(token===term) best=Math.max(best,50);
          else if(token.startsWith(term)) best=Math.max(best,40);
          else if(token.includes(term)) best=Math.max(best,30);
        }
        if(!best&&fuzzy&&term.length>=4&&term.length<=32&&/\p{L}/u.test(term)){
          const max=term.length>=7?2:1;
          for(const token of tokens){
            if(token.length<3||token.length>32||Math.abs(token.length-term.length)>max)continue;
            const cost=term.length*token.length;
            if(budget<cost)break;
            budget-=cost;
            const edits=distance(term,token,max);
            if(edits<=max)best=Math.max(best,20-edits*5);
          }
        }
        if(!best){sum=0;break;}
        sum+=best;
      }
      if(sum) score=sum/terms.length;
    }
    if(score||options.preserveAll)ranked.push({row,score,index});
  });
  return ranked.sort((a,b)=>b.score-a.score||a.index-b.index).map(x=>x.row);
}
