// Dry run: 5 types of incomplete address, 4 versions each. Read-only lookups, no orders or messages.
require('dotenv').config({ path: __dirname + '/.env' });
const { checkAddress } = require('./lib/address');

const CASES = [
  { type: '1. Area / locality missing', runs: [
    { lines: ['Merulaxmi Society'], city: 'Surat', state: 'Gujarat', pin: '395005' },
    { lines: ['A-12, Merulaxmi Society'], city: 'Surat', state: 'Gujarat', pin: '395005' },
    { lines: ['12 Merulaxmi Soc'], city: 'Surat', state: '', pin: '395005' },
    { lines: ['Merulaxmi Society, near Rander Road'], city: 'Surat', state: 'Gujarat', pin: '' },
  ]},
  { type: '2. Flat / house number missing', runs: [
    { lines: ['Prestige Shantiniketan, Whitefield'], city: 'Bengaluru', state: 'Karnataka', pin: '560048' },
    { lines: ['Prestige Shantiniketan Tower 5'], city: 'Bengaluru', state: 'Karnataka', pin: '560048' },
    { lines: ['Shantiniketan Apartments, ITPL Main Road'], city: 'Bangalore', state: '', pin: '560048' },
    { lines: ['Flat 5032, Prestige Shantiniketan, Whitefield'], city: 'Bengaluru', state: 'Karnataka', pin: '560048' },
  ]},
  { type: '3. Wrong PIN code', runs: [
    { lines: ['H.No. 45, Sector 15, Rohini'], city: 'Delhi', state: 'Delhi', pin: '110001' },
    { lines: ['H.No. 45, Sector 15, Rohini'], city: 'Delhi', state: 'Delhi', pin: '110089' },
    { lines: ['H.No. 45, Sector 15, Rohini'], city: 'Delhi', state: 'Delhi', pin: '400089' },
    { lines: ['H.No. 45, Sector 15, Rohini'], city: 'Delhi', state: 'Delhi', pin: '11008' },
  ]},
  { type: '4. Landmark only / vague', runs: [
    { lines: ['Near Hanuman Mandir'], city: 'Pune', state: 'Maharashtra', pin: '411018' },
    { lines: ['Near Hanuman Mandir, Pimpri'], city: 'Pune', state: 'Maharashtra', pin: '411018' },
    { lines: ['Opp. Big Bazaar, Pimpri'], city: 'Pune', state: 'Maharashtra', pin: '411018' },
    { lines: ['House 7, behind Hanuman Mandir, Pimpri Gaon'], city: 'Pune', state: 'Maharashtra', pin: '411017' },
  ]},
  { type: '5. Spelling mistakes / PIN missing', runs: [
    { lines: ['B-204, Gokuldham Society, Goregaon East'], city: 'Mumbai', state: 'Maharashtra', pin: '' },
    { lines: ['B-204 Gokuldam Socity, Goregon East'], city: 'Mumbai', state: '', pin: '' },
    { lines: ['B 204, Gokuldham, Goregaon E'], city: 'Bombay', state: 'Maharastra', pin: '' },
    { lines: ['B-204, Gokuldham Society, Goregaon East'], city: 'Mumbai', state: 'Maharashtra', pin: '400063' },
  ]},
];

(async () => {
  for (const cs of CASES) {
    console.log(`\n================ ${cs.type} ================`);
    for (const [i, a] of cs.runs.entries()) {
      console.log(`\nRun ${i + 1}: ${[...a.lines, a.city, a.state, a.pin].filter(Boolean).join(', ')}`);
      try {
        const r = await checkAddress(a);
        console.log(`  RESULT    : ${r.title} (Google is ${r.confidence.toLowerCase()} confidence)`);
        console.log(`  For courier: ${r.correctedAddress}`);
        r.changes.forEach(c => console.log(`  Changed   : ${c}`));
        r.checklist.filter(x => x.required && x.status === 'missing').forEach(x => console.log(`  Missing   : ${x.label}`));
        r.checklist.filter(x => x.status === 'problem').forEach(x => console.log(`  Problem   : ${x.note}`));
      } catch (err) {
        console.log(`  ERROR     : ${err.message}`);
      }
    }
  }
})();
