import { marked, type Token, type Tokens } from "marked";
import { useMemo, type ReactNode } from "react";

// Показуємо тільки текст і структуру. Вкладені скрипти та зовнішні ресурси не запускаємо.
function runs(tokens: Token[],depth=0):ReactNode {
    return tokens.map((t,i)=>{
        if(depth>12)return t.raw;
        const body = "tokens" in t && t.tokens ? runs(t.tokens,depth+1) : "text" in t ? t.text : t.raw;
        switch(t.type){
            case "strong": return <strong key={i}>{body}</strong>;
            case "em": return <em key={i}>{body}</em>;
            case "heading": return <h3 key={i}>{body}</h3>;
            case "br": return <br key={i}/>;
            case "space": return null;
            case "paragraph": return <p key={i}>{body}</p>;
            case "list": return <ul key={i}>{t.items.map((item:Tokens.ListItem,j:number)=><li key={j}>{runs(item.tokens,depth+1)}</li>)}</ul>;
            case "table": return <div style={{overflowX:"auto"}} key={i}>
                <table style={{width:"100%",borderCollapse:"collapse"}}><tbody>
                    {[t.header,...t.rows].map((row,n)=><tr key={n}>{row.map((c:Tokens.TableCell,j:number)=>
                        <td style={{padding:8,border:"1px solid var(--app-border)",fontWeight:n?400:600}} key={j}>{runs(c.tokens,depth+1)}</td>)}</tr>)}
                </tbody></table></div>;
            default: return <span key={i}>{body}</span>;
        }
    });
}

export function PreviewText({text}:{text:string}){
    const content=useMemo(()=>runs(marked.lexer(text)),[text]);
    return <div style={{overflowWrap:"anywhere",lineHeight:1.65}}>{content}</div>;
}