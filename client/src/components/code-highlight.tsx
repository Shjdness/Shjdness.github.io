import { PrismAsyncLight as SyntaxHighlighter } from "react-syntax-highlighter";
import {
  base16AteliersulphurpoolLight,
  vscDarkPlus,
} from "react-syntax-highlighter/dist/esm/styles/prism";

export default function Highlight({dark,language,code,style}:{dark:boolean;language:string;code:string;style:React.CSSProperties}){
    return <SyntaxHighlighter PreTag="div" className="rounded" language={language} style={dark?vscDarkPlus:base16AteliersulphurpoolLight}
        wrapLongLines codeTagProps={{style}}>{code}</SyntaxHighlighter>;
}
