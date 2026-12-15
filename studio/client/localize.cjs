// Перекладаємо тільки рядки коду. Вміст документів та введення користувачів не обходимо.
const ts=require("wrz-ts-parser");
const dict=require("./en.json");
const uk=/[а-яіїєґ]/i;
function parts(value,fn){
    return value.replace(/[^<>"\n{}]+/g,s=>{
        const k=s.trim();
        return uk.test(k)?s.replace(k,()=>fn(k)||k):s;
    });
}
function transform(code,id,studio=false,lookup=k=>dict[k]){
    const ast=ts.createSourceFile(id,code,ts.ScriptTarget.Latest,true);
    const edits=[];
    function visit(n){
        const jsx=ts.isJsxText(n);
        const literal=ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n);
        const p=n.parent;
        const gate=studio?"__wrzEnglish":'globalThis.document?.documentElement.lang==="en"';
        if((ts.isTemplateHead(n)||ts.isTemplateMiddle(n)||ts.isTemplateTail(n)) && uk.test(n.text)){
            const raw=n.text, en=parts(raw,lookup);
            if(en!==raw){
                const a=n.getStart(ast)+1, b=n.end-(ts.isTemplateTail(n)?1:2);
                edits.push([a,b,"$"+"{"+gate+"?"+JSON.stringify(en)+":"+JSON.stringify(raw)+"}"]);
            }
        }
        if(literal && n.text==="uk-UA" && (ts.isCallExpression(p)||ts.isNewExpression(p)) && /DateTimeFormat|NumberFormat|toLocale(Date|Time)?String/.test(p.expression?.getText(ast)||""))
            edits.push([n.getStart(ast),n.end,'('+gate+'?"en-GB":"uk-UA")']);
        if((jsx||literal)&&uk.test(n.text)&&p.name!==n&&!ts.isLiteralTypeNode(p)&&!ts.isCaseClause(p)&&
            !(ts.isCallExpression(p)&&["ui","t"].includes(p.expression.getText(ast)))&&
            !(ts.isJsxAttribute(p)&&!["title","label","aria-label","placeholder","description","alt","tooltip","error","eyebrow","nothingFoundMessage","message","caption","confirmLabel","cancelLabel","emptyTitle","errorTitle","searchLabel","emptyDescription","searchPlaceholder","newLabel","emptyText","errorText"].includes(p.name.getText(ast)))) {
            const raw=n.text;
            const en=parts(raw,lookup);
            if(en!==raw){
                const start=jsx?n.pos:n.getStart(ast), end=n.end;
                const expr="("+gate+"?"+JSON.stringify(en)+":"+JSON.stringify(raw)+")";
                edits.push([start,end,jsx||ts.isJsxAttribute(p)?"{"+expr+"}":expr]);
            }
        }
        ts.forEachChild(n,visit);
    }
    visit(ast);
    for(const [a,b,value] of edits.reverse())code=code.slice(0,a)+value+code.slice(b);
    return code;
}
function studioScript(code,body){
    const labels={};
    parts(body,k=>{if(dict[k])labels[k]=dict[k]});
    return 'const __wrzEnglish=('+function(labels){
        let en=false;
        try{en=localStorage.getItem("wrz.lang")==="en"}catch{}
        if(en){
            document.documentElement.lang="en";
            const app=document.getElementById("app");
            app.lang="en";
            const tr=s=>Object.hasOwn(labels,s.trim())?s.replace(s.trim(),()=>labels[s.trim()]):s;
            document.title=tr(document.title);
            const walker=document.createTreeWalker(app,NodeFilter.SHOW_TEXT);
            while(walker.nextNode())walker.currentNode.data=tr(walker.currentNode.data);
            for(const el of app.querySelectorAll("*"))for(const key of ["title","placeholder","data-tip","aria-label","alt"])
                if(el.hasAttribute(key))el.setAttribute(key,tr(el.getAttribute(key)));
        }
        return en;
    }.toString()+')('+JSON.stringify(labels)+');\n'+transform(code,"studio.js",true);
}
module.exports={parts,transform,studioScript};
