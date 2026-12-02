// Word lists for the sentiment engine (utils/sentiment.js). Plain data, easy to extend.
// Format of each entry:  word value [emotion]
//   value   -4 (very negative) .. +4 (very positive)
//   emotion joy | love | anger | sadness | fear   (optional, used for the "dominant emotion" label)
// Roman-Hindi ("Hinglish") words are kept in a separate list so the engine can tell which language a post leans on.

const parse = (text) => {
  const map = new Map();
  for (const line of text.split('\n')) {
    const [word, value, emotion] = line.trim().split(/\s+/);
    if (word && value) map.set(word, { v: Number(value), e: emotion || null });
  }
  return map;
};

export const EN = parse(`
good 1.9 joy
great 3.1 joy
excellent 3.2 joy
amazing 2.8 joy
awesome 3.1 joy
fantastic 3.2 joy
wonderful 2.7 joy
lovely 2.8 love
love 3.2 love
loved 3.0 love
loves 2.8 love
loving 2.6 love
adore 3.0 love
enjoy 2.2 joy
enjoyed 2.2 joy
enjoying 2.2 joy
happy 2.7 joy
happier 2.7 joy
glad 2.0 joy
nice 1.8 joy
best 3.2 joy
better 1.9
brilliant 2.8 joy
helpful 1.8
helped 1.8
helps 1.5
help 1.0
beautiful 2.9 joy
perfect 2.7 joy
pleased 2.0 joy
thanks 1.9 joy
thank 1.5 joy
congratulations 2.9 joy
congrats 2.9 joy
win 2.4 joy
won 2.4 joy
excited 2.3 joy
proud 2.4 joy
cool 1.3 joy
fun 2.3 joy
delighted 3.0 joy
thrilled 3.0 joy
impressed 2.2 joy
impressive 2.3 joy
superb 3.1 joy
outstanding 3.0 joy
wow 2.0 joy
smooth 1.5
deserved 1.8
enjoyable 2.4 joy
super 2.5 joy
yay 2.4 joy
grateful 2.3 joy
recommend 1.8
learned 1.2
learn 0.8
fine 0.8
lol 1.0 joy
laughing 1.8 joy
laugh 1.8 joy
funny 2.0 joy
hilarious 2.4 joy
cute 2.1 love
sweet 1.9 love
gorgeous 2.9 love
epic 2.6 joy
legend 2.4 joy
fire 1.2
clean 1.0
easy 1.3
fast 1.2
reliable 1.8
elegant 2.1
solid 1.5
favourite 2.3 love
favorite 2.3 love
sick 0.0
relieved 2.2 joy
relief 2.0 joy
cozy 2.2 joy
comfortable 1.9 joy
pleasant 2.1 joy
friendly 2.0 joy
tasty 2.3 joy
delicious 2.8 joy
yummy 2.5 joy
smoothly 1.9
satisfied 2.0 joy
satisfying 2.0 joy
blessed 2.6 joy
inspired 2.3 joy
inspiring 2.4 joy
useful 1.8
relaxing 2.0 joy
refreshing 2.0 joy
disaster -2.8 fear
inconvenient -1.6 anger
ruined -2.6 anger
ruin -2.4 anger
letdown -2.2 sadness
dirty -1.9 anger
noisy -1.4
tough -0.9
difficult -1.1
hard -0.6
dismissive -2.0 anger
shocked -1.0 fear
shocking -1.4 fear
disgusted -2.6 anger
unacceptable -2.4 anger
overpriced -1.8
mehenga -1.2
lags -1.4
lagging -1.5
glitch -1.5
glitchy -1.8
sadly -1.5 sadness
unfortunately -1.4 sadness
sorry -1.2 sadness
hopeless -2.4 sadness
helpless -2.1 fear
cheap 0.6
well 1.4
worth 1.8 joy
obsessed 1.8 love
shameful -2.4 anger
joke -1.6 anger
late -1.2
nobody -1.2 sadness
ignored -1.8 sadness
kamzor -1.8
bad -2.5 sadness
terrible -3.1 anger
awful -3.0 anger
worst -3.1 anger
horrible -2.5 anger
hate -2.7 anger
hated -2.7 anger
hates -2.7 anger
stupid -2.4 anger
idiot -2.5 anger
angry -2.3 anger
furious -3.0 anger
disgusting -2.9 anger
sad -2.1 sadness
useless -2.3 anger
pathetic -2.5 anger
annoying -2.0 anger
annoyed -2.0 anger
disappointed -2.2 sadness
disappointing -2.2 sadness
disappointment -2.2 sadness
boring -1.9
bored -1.6
waste -1.8 anger
worthless -2.4 anger
crash -1.7
crashes -1.7
crashing -1.7
crashed -1.7
buggy -1.8
bug -1.3
bugs -1.3
slow -1.4
broken -2.0
fail -2.0
failed -2.0
fails -2.0
failure -2.3
poor -2.0
sucks -2.5 anger
suck -2.5 anger
ugly -2.3
rude -2.2 anger
scam -2.9 anger
fraud -2.9 anger
trash -2.4 anger
garbage -2.5 anger
nonsense -1.9 anger
ridiculous -1.9 anger
unhappy -2.4 sadness
upset -2.2 sadness
miserable -2.9 sadness
nightmare -2.6 fear
pain -2.0 sadness
painful -2.2 sadness
hurt -2.0 sadness
lonely -2.0 sadness
missing -1.0 sadness
miss -1.0 sadness
cry -2.1 sadness
crying -2.1 sadness
cried -2.1 sadness
scared -2.0 fear
afraid -2.0 fear
worried -1.6 fear
worry -1.5 fear
anxious -1.9 fear
stress -2.0 fear
stressed -2.0 fear
tired -1.2 sadness
problem -1.5
problems -1.5
issue -1.0
issues -1.0
complaint -1.5
complaints -1.5
delay -1.2
delayed -1.2
worse -2.1
mess -1.8
regret -2.0 sadness
unfair -2.1 anger
wrong -1.8
noise -0.8
ugh -1.8 anger
annoy -2.0 anger
terrifying -2.6 fear
depressing -2.5 sadness
depressed -2.6 sadness
exhausted -1.8 sadness
overrated -1.6
laggy -1.8
lag -1.4
expensive -1.0
spam -1.8 anger
spamming -1.9 anger
meaningless -2.0
pointless -2.1
toxic -2.5 anger
cringe -1.8
dull -1.5
`);

export const HI = parse(`
accha 1.9 joy
acha 1.9 joy
achha 1.9 joy
achi 1.9 joy
acchi 1.9 joy
acche 1.9 joy
badhiya 2.4 joy
badiya 2.4 joy
mast 2.4 joy
zabardast 3.0 joy
kamaal 2.8 joy
shandar 2.9 joy
behtareen 2.9 joy
jhakaas 2.8 joy
bindaas 2.0 joy
mazedaar 2.3 joy
maza 2.0 joy
mazaa 2.0 joy
khush 2.5 joy
khushi 2.4 joy
pyaar 2.8 love
pyara 2.6 love
pyari 2.6 love
sundar 2.4 love
shukriya 2.0 joy
dhanyavaad 2.0 joy
theek 0.8
sahi 1.3
lajawab 2.9 joy
fatafat 1.0
bura -2.3 sadness
buri -2.3 sadness
bekar -2.5 anger
bakwas -2.6 anger
ghatiya -2.9 anger
faltu -2.2 anger
kharab -2.4 anger
wahiyat -2.8 anger
gussa -2.3 anger
dukh -2.3 sadness
udaas -2.2 sadness
pareshan -2.0 fear
nafrat -2.8 anger
afsos -1.8 sadness
galat -1.8
bewakoof -2.4 anger
dhokha -2.7 anger
bore -1.8
thakaan -1.4 sadness
darr -1.8 fear
rona -2.0 sadness
`);

// words that flip the meaning of a nearby cue
export const NEGATORS_BEFORE = new Set([
  'not', 'no', 'never', 'nothing', 'none', 'neither', 'nor', 'without', 'cannot', 'hardly', 'barely',
  "can't", "don't", "doesn't", "didn't", "isn't", "wasn't", "aren't", "weren't", "won't", "wouldn't",
  "shouldn't", "couldn't", "haven't", "hasn't", "hadn't", "ain't",
  'cant', 'dont', 'doesnt', 'didnt', 'isnt', 'wasnt', 'arent', 'wont', 'wouldnt', 'shouldnt', 'couldnt',
]);
// Roman-Hindi negation comes AFTER the word: "accha nahi hai"
export const NEGATORS_AFTER = new Set(['nahi', 'nahin', 'nhi', 'nai']);

export const BOOSTERS = new Set([
  'very', 'really', 'extremely', 'so', 'soo', 'totally', 'absolutely', 'completely', 'utterly', 'truly',
  'incredibly', 'super', 'too', 'quite', 'highly', 'deeply', 'seriously', 'insanely',
  'bahut', 'bohot', 'bahot', 'bohut', 'bilkul', 'ekdum', 'kaafi', 'zyada', 'behad',
]);
export const DAMPENERS = new Set([
  'slightly', 'somewhat', 'barely', 'marginally', 'mildly', 'fairly', 'thoda', 'thodi', 'zara', 'thoda-sa',
]);
export const CONTRAST = new Set(['but', 'however', 'though', 'although', 'yet', 'lekin', 'magar', 'parantu', 'phir-bhi']);

export const EMOJI = new Map(Object.entries({
  '😭': [-1.8, 'sadness'], '😢': [-2.2, 'sadness'], '😞': [-2.0, 'sadness'], '😔': [-1.8, 'sadness'], '☹': [-1.8, 'sadness'],
  '🙁': [-1.6, 'sadness'], '😡': [-2.8, 'anger'], '😠': [-2.5, 'anger'], '🤬': [-3.0, 'anger'], '😤': [-1.8, 'anger'],
  '💔': [-2.8, 'sadness'], '😒': [-1.4, 'anger'], '🙄': [-1.0, 'anger'], '👎': [-2.0, null], '💩': [-2.5, 'anger'],
  '🤮': [-3.0, 'anger'], '😱': [-1.2, 'fear'], '😨': [-1.8, 'fear'], '😰': [-1.6, 'fear'], '😩': [-1.8, 'sadness'],
  '😫': [-1.8, 'sadness'], '😬': [-0.5, 'fear'], '🥺': [-0.6, 'sadness'],
  '😍': [3.0, 'love'], '🥰': [3.0, 'love'], '😘': [2.6, 'love'], '❤': [3.0, 'love'], '💕': [2.8, 'love'], '💖': [2.8, 'love'],
  '😂': [1.8, 'joy'], '🤣': [1.9, 'joy'], '😊': [2.5, 'joy'], '😀': [2.2, 'joy'], '😃': [2.2, 'joy'], '😄': [2.4, 'joy'],
  '😁': [2.3, 'joy'], '🎉': [2.8, 'joy'], '🥳': [3.0, 'joy'], '🤩': [3.0, 'joy'], '👍': [2.0, null], '👏': [2.2, 'joy'],
  '🙌': [2.4, 'joy'], '🔥': [1.5, 'joy'], '😎': [1.8, 'joy'], '🙏': [1.5, null], '✨': [1.2, 'joy'], '💯': [2.4, 'joy'],
  '😅': [0.3, null], '😐': [0, null], '🤔': [0, null],
}));

// Sarcasm openers: treated as ONE negative cue (the literal words are positive but the meaning is not).
export const SARCASM_PHRASES = [
  ['oh great', -2.6], ['just great', -2.6], ['yeah right', -2.2], ['yeah sure', -2.0],
  ['oh wow', -1.6], ['thanks for nothing', -2.6], ['oh joy', -2.2], ['real smart', -2.2], ['thanks a lot', -1.8],
];
export const SARCASM_EMOJI = new Set(['🙄', '😒']);

// First-person / strong-claim wording: these raise "opinion strength", not sentiment.
export const OPINION_PHRASES = [
  'i think', 'i feel', 'i believe', 'in my opinion', 'imo', 'imho', 'i hate', 'i love', 'i guess', 'honestly',
  'should', 'must', 'clearly', 'obviously', 'always', 'never', 'everyone', 'nobody', 'worst', 'best',
  'mujhe lagta hai', 'meri raay',
];
