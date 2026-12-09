// Historic inbox links still carry a secret fragment. It has no action in the
// archive. Discard it before any navigation or logging can copy the URL.
export function captureReportVerification(){
  if(!/^\/life\/reports\/?$/.test(window.location.pathname)||!window.location.hash.startsWith('#verify='))return;
  try{window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search);}
  catch{window.location.hash='';}
}
