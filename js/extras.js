// Kracht- en mobiliteitstrainingen voor hardlopers.
// Doel: blessurepreventie (kuiten, heupen, romp) en loopeconomie.

export const EXERCISES = {
  squat: { name: 'Squat', how: 'Voeten op heupbreedte, zak tot je bovenbenen horizontaal zijn, knieën in lijn met je tenen.', target: 'Bovenbenen, billen' },
  splitSquat: { name: 'Bulgarian split squat', how: 'Achterste voet op een bank of stoel, zak recht naar beneden op je voorste been.', target: 'Bovenbenen, billen, balans' },
  lunge: { name: 'Lunges (uitvalspas)', how: 'Grote stap vooruit, achterste knie bijna op de grond, romp rechtop.', target: 'Bovenbenen, billen' },
  sldl: { name: 'Single-leg deadlift', how: 'Op één been, kantel vanuit je heup met een rechte rug, andere been naar achteren.', target: 'Hamstrings, billen, balans' },
  calfRaise: { name: 'Kuitheffen (excentrisch)', how: 'Op de rand van een trap, op twee voeten omhoog, op één voet langzaam (3 tellen) zakken.', target: 'Kuiten, achillespees' },
  soleus: { name: 'Kuitheffen met gebogen knie', how: 'Knie licht gebogen (zittend of staand), omhoog op de tenen en langzaam zakken.', target: 'Soleus (diepe kuitspier)' },
  bridge: { name: 'Glute bridge (één been)', how: 'Op je rug, één voet op de grond, til je heupen op tot een rechte lijn.', target: 'Billen, hamstrings' },
  hipThrust: { name: 'Hip thrust', how: 'Schouders op een bank, gewicht op je heupen, duw je heupen omhoog.', target: 'Billen' },
  stepUp: { name: 'Step-ups', how: 'Stap op een stevige bank of traptrede, duw af met het bovenste been.', target: 'Bovenbenen, billen' },
  clamshell: { name: 'Clamshells', how: 'Op je zij met gebogen knieën, open de bovenste knie zonder je heup te kantelen (met elastiek is zwaarder).', target: 'Heupabductoren' },
  sidePlank: { name: 'Zijplank', how: 'Op je onderarm, lichaam in één rechte lijn, heupen omhoog.', target: 'Schuine buikspieren, heup' },
  plank: { name: 'Plank', how: 'Op je onderarmen, lichaam in een rechte lijn, buik en billen aanspannen.', target: 'Romp' },
  deadBug: { name: 'Dead bug', how: 'Op je rug, armen en benen omhoog, strek tegenovergestelde arm en been uit zonder je onderrug te bollen.', target: 'Romp, coördinatie' },
  birdDog: { name: 'Bird dog', how: 'Op handen en knieën, strek tegenovergestelde arm en been, houd je rug stil.', target: 'Romp, rug' },
  nordic: { name: 'Nordic hamstring curl', how: 'Op je knieën met vastgezette enkels, laat je zo langzaam mogelijk voorover zakken.', target: 'Hamstrings (blessurepreventie)' },
  pogo: { name: 'Pogo jumps', how: 'Kleine, snelle sprongetjes vanuit je enkels met stijve knieën.', target: 'Reactiviteit, achillespees' },
  // mobiliteit
  hipFlexor: { name: 'Heupbuigerstretch', how: 'In een uitvalspositie, achterste knie op de grond, duw je heup naar voren.', target: 'Heupbuigers' },
  calfStretch: { name: 'Kuitstretch', how: 'Tegen een muur, achterste been gestrekt, hiel op de grond. Daarna met gebogen knie.', target: 'Kuiten' },
  hamstring: { name: 'Hamstringstretch', how: 'Hiel op een verhoging, buig vanuit je heup naar voren met een rechte rug.', target: 'Hamstrings' },
  pigeon: { name: 'Duifhouding', how: 'Voorste been gebogen voor je, achterste been gestrekt, zak met je romp naar voren.', target: 'Billen, heup' },
  legSwings: { name: 'Beenzwaaien', how: 'Steun tegen een muur en zwaai je been ontspannen voor- en achterwaarts, daarna zijwaarts.', target: 'Heupmobiliteit' },
  foamRoll: { name: 'Foamrollen', how: 'Rol rustig over kuiten, bovenbenen en billen, 30-60 sec per spiergroep.', target: 'Spierspanning' },
  ankle: { name: 'Enkelmobiliteit', how: 'Voet tegen de muur, duw je knie richting de muur zonder je hiel op te tillen.', target: 'Enkels' },
};

const S = (id, sets, reps, note = '') => ({ id, ...EXERCISES[id], sets, reps, note });

/** Krachttraining, afhankelijk van fase en ervaring. variant 0 of 1 wisselt de oefeningen af. */
export function strengthSession(phase, experience, variant = 0) {
  const beginner = experience === 'beginner';
  if (phase === 'taper') {
    return {
      type: 'strength', title: 'Lichte kracht (onderhoud)', minutes: 20,
      exercises: [S('calfRaise', 2, '12'), S('bridge', 2, '10 per been'), S('sidePlank', 2, '30 sec per kant'), S('deadBug', 2, '8 per kant')],
      notes: 'Licht houden, zodat je fris aan de start staat. Geen spierpijn opzoeken.',
    };
  }
  if (phase === 'base') {
    const a = variant % 2 === 0;
    return {
      type: 'strength', title: a ? 'Kracht A: benen & romp' : 'Kracht B: stabiliteit & heupen', minutes: beginner ? 30 : 40,
      exercises: a
        ? [S('squat', 3, beginner ? '10' : '8 (zwaar)'), S('splitSquat', 3, '8 per been'), S('calfRaise', 3, '12'), S(beginner ? 'bridge' : 'hipThrust', 3, '10'), S('plank', 3, '40 sec'), S('sidePlank', 2, '30 sec per kant')]
        : [S('sldl', 3, '8 per been'), S('stepUp', 3, '10 per been'), S('soleus', 3, '15'), S('clamshell', 2, '15 per kant'), S(beginner ? 'birdDog' : 'nordic', 3, beginner ? '8 per kant' : '5'), S('deadBug', 2, '8 per kant')],
      notes: 'Basisfase: hier bouw je kracht op. Kies een gewicht waarmee de laatste herhalingen zwaar zijn. Doe dit liefst op een rustige dag of na een rustige loop, niet vlak voor een zware training.',
    };
  }
  // opbouw en specifiek: onderhoud + explosiviteit
  return {
    type: 'strength', title: 'Kracht: onderhoud & explosiviteit', minutes: 30,
    exercises: [S('squat', 2, '6 (zwaar)'), S('sldl', 2, '6 per been'), S('calfRaise', 3, '10'), ...(beginner ? [] : [S('pogo', 3, '20')]), S('sidePlank', 2, '30 sec per kant'), S('deadBug', 2, '8 per kant')],
    notes: 'Minder sets dan in de basisfase: je houdt je kracht vast zonder dat het je looptrainingen in de weg zit.',
  };
}

export function mobilitySession() {
  return {
    type: 'mobility', title: 'Mobiliteit & stretchen', minutes: 12,
    exercises: [S('legSwings', 1, '10 per richting'), S('hipFlexor', 2, '30 sec per kant'), S('calfStretch', 2, '30 sec per kant'), S('hamstring', 2, '30 sec per kant'), S('pigeon', 1, '45 sec per kant'), S('foamRoll', 1, '5 min')],
    notes: 'Rustig na je duurloop of op een rustdag. Niet doorstretchen bij pijn.',
  };
}

export function absenceCircuit() {
  return {
    type: 'strength', title: 'Circuit zonder materiaal (afwezig)', minutes: 20,
    exercises: [S('squat', 3, '15'), S('lunge', 3, '10 per been'), S('calfRaise', 3, '15 per been'), S('bridge', 3, '12 per been'), S('plank', 3, '45 sec'), S('sidePlank', 2, '30 sec per kant')],
    notes: 'Voor als je weg bent (bijvoorbeeld op oefening) en tijd hebt. Houdt je benen en romp sterk, zodat de terugkeer soepeler gaat. Helemaal optioneel.',
  };
}

export function extraToText(x) {
  return `${x.notes}\n\n` + x.exercises.map((e) => `• ${e.name}: ${e.sets}× ${e.reps}${e.note ? ` (${e.note})` : ''}`).join('\n');
}
