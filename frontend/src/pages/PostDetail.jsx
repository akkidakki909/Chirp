import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { FiArrowLeft } from 'react-icons/fi';
import { apiClient } from '../api/client';
import PostCard from '../components/Post/PostCard';
import { useAuth } from '../context/AuthContext';
import { normalizeTweet } from '../utils/format';
import './PostDetail.css';

const mapTweet = normalizeTweet;
export default function PostDetail() {
 const { id } = useParams(); const navigate = useNavigate(); const { user } = useAuth();
 const [thread,setThread]=useState([]); const [reply,setReply]=useState(''); const [error,setError]=useState(''); const [busy,setBusy]=useState(false);
 const load=async()=>{try{const {data}=await apiClient.get(`/tweets/${id}/thread`);setThread(data.map(mapTweet));setError('');}catch(e){setError(e.response?.data?.error||'Could not load this post.');}};
 useEffect(()=>{load();},[id]);
 const sendReply=async()=>{if(!reply.trim()||busy)return;setBusy(true);try{await apiClient.post('/tweets',{content:reply.trim(),parentTweetId:id});setReply('');await load();}catch(e){setError(e.response?.data?.error||'Reply could not be saved.');}finally{setBusy(false);}};
 return <div className="feed-container page-enter" id="post-detail"><div className="page-header"><button className="back-btn btn-ghost" onClick={()=>navigate(-1)}><FiArrowLeft size={20}/></button><h1>Post</h1></div>{error&&<p className="text-danger text-sm">{error}</p>}{thread.length? <>{thread[0].parentTweetId&&<button className="btn btn-ghost btn-sm" onClick={()=>navigate(`/post/${thread[0].parentTweetId}`)}>↑ View the post this replies to</button>}<PostCard key={thread[0].id} post={thread[0]}/><div className="reply-composer-section"><textarea className="compose-textarea" placeholder="Write a reply…" value={reply} onChange={e=>setReply(e.target.value)} maxLength={280}/><button className="btn btn-primary btn-sm" onClick={sendReply} disabled={!reply.trim()||busy}>{busy?'Sending…':'Reply'}</button></div>{thread.slice(1).map(t=><div key={t.id} style={{marginLeft:Math.min((t.depth||1)-1,4)*16}}><PostCard post={t}/></div>)}</>:!error&&<p className="text-secondary">Loading post…</p>}</div>;
}
