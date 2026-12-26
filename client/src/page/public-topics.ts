type TopicEntry={top?:number|null;draft?:number|null;hashtags:{name:string}[]};

// Only tags deliberately put on a pinned, public article can name a topic.
export function selectedTopics(entries:TopicEntry[]){
    const topics=entries.filter(item=>item.top===1&&!item.draft)
        .flatMap(item=>item.hashtags.map(tag=>tag.name))
        .filter(name=>/^专题[：:]\S/.test(name));
    return [...new Set(topics)].slice(0,5);
}
