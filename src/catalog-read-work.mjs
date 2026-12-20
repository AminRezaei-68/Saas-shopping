function detached(){
 return new Error('Listing response closed');
}

// Holds the leased read connection until both the query and its cancellation have settled.
export function catalogReadWork(pool,response,cancel,{reuseAfterCancel=false}={}){
 const pending=new Set();
 async function run(args){
  if(response.destroyed)throw detached();
  const client=await pool.connect();
  let cancellation,err,finished=false,sent=false;
  const onClose=()=>{
   if(!finished&&!cancellation&&Number.isSafeInteger(client.processID)&&client.processID>0)
    cancellation=Promise.resolve().then(()=>cancel(client.processID)).then(()=>true,()=>false);
  };
  try{
   if(response.destroyed)throw detached();
   response.once('close',onClose);
   sent=true;
   return await client.query(...args);
  }catch(error){err=error;throw error;}
  finally{
   finished=true;
   response.off('close',onClose);
   let discard=sent?(err??(cancellation?true:undefined)):undefined;
   if(cancellation){
    const cancellationResolved=await cancellation;
    if(reuseAfterCancel&&cancellationResolved&&(!err||err.code==='57014')){
     // Use the still-exclusive connection once more before allowing unrelated work to borrow it.
     // A successfully completed synchronization query proves the cancellation no longer applies.
     try{await client.query('SELECT 1');discard=undefined;}
     catch(error){discard=error;}
    }
   }
   client.release(discard);
  }
 }
 return {
  pool:{query:(...args)=>{
   const task=run(args);
   pending.add(task);
   const clear=()=>pending.delete(task);
   task.then(clear,clear);
   return task;
  }},
  drain:()=>Promise.allSettled([...pending])
 };
}
