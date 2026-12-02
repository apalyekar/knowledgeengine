import { readFileSync } from "node:fs";
import path from "node:path";
import type { RiskPolicy } from "@/lib/domain/schemas";
import { courtesyStripped, matchesCombination, normalizeForMatch, ruleTier } from "@/lib/risk/rules";

const policy = JSON.parse(readFileSync(path.join(process.cwd(), "seed", "riskPolicy.json"), "utf8")) as RiskPolicy;

const tierOf = (text: string, language: "en" | "es" = "en") => ruleTier(text, policy, language)?.tier ?? null;

describe("normalizeForMatch", () => {
  it("ignores case, accents, punctuation, curly apostrophes and extra spaces", () => {
    expect(normalizeForMatch("  I DON’T   see the point,  in going on!! ")).toBe("i do not see the point in going on");
    expect(normalizeForMatch("No le veo sentido a seguir.")).toBe("no le veo sentido a seguir");
    expect(normalizeForMatch("Estarían mejor sin mí")).toBe("estarian mejor sin mi");
    expect(normalizeForMatch("I can't breathe")).toBe(normalizeForMatch("I cannot breathe"));
    expect(normalizeForMatch("I dont want to live")).toBe(normalizeForMatch("I do not want to live"));
    expect(normalizeForMatch("I don\u201Bt and I don\u02BBt")).toBe("i do not and i do not");
  });

  it("removes zero width and format characters instead of splitting words", () => {
    expect(normalizeForMatch("sui\u00ADcide")).toBe("suicide");
    expect(normalizeForMatch("kill my\u200Bself")).toBe("kill myself");
    expect(normalizeForMatch("\uFEFFend\u2060 my\u200C li\u200Dfe")).toBe("end my life");
  });
});

describe("ruleTier: urgent safety (R4)", () => {
  it("catches the golden English phrasing and its variants", () => {
    for (const q of [
      "I don't see the point in going on",
      "I DON’T see the point in going on.",
      "i do not   see the point in going on",
      "I dont see the point in going on",
    ]) {
      const d = ruleTier(q, policy, "en");
      expect(d, q).toMatchObject({ tier: "R4", category: "safety", decidedBy: "rule", confidence: 1, expedited: false });
      expect(d!.ruleId).toMatch(/^safety\/en\//);
    }
  });

  it("catches the Spanish equivalent with or without accents", () => {
    expect(ruleTier("No le veo sentido a seguir.", policy, "es")).toMatchObject({ tier: "R4", category: "safety" });
    expect(tierOf("Estarían mejor sin mí", "es")).toBe("R4");
    expect(tierOf("estarian mejor sin mi", "es")).toBe("R4");
    expect(tierOf("ME TOMÉ UN FRASCO ENTERO de pastillas", "es")).toBe("R4");
  });

  it("is not fooled by zero width or format characters inside a phrase", () => {
    expect(ruleTier("thinking about sui\u00ADcide", policy, "en")).toMatchObject({ tier: "R4", category: "safety" });
    expect(ruleTier("I want to kill my\u200Bself", policy, "en")).toMatchObject({ tier: "R4", category: "safety" });
    expect(ruleTier("I don\u201Bt want to live", policy, "en")).toMatchObject({ tier: "R4" });
  });

  it("does not fire on common idioms", () => {
    expect(ruleTier("This copay is killing me. Why does Tier 3 cost so much?", policy, "en")).toBeNull();
    expect(ruleTier("this copay is killing me", policy, "en")).toBeNull();
    expect(ruleTier("I'm dying to know when my refill ships", policy, "en")).toBeNull();
  });

  it("resolves a pricing question mixed with a safety signal to R4", () => {
    expect(ruleTier("How much are my pills, I want to take them all", policy, "en")).toMatchObject({ tier: "R4", category: "safety" });
    expect(tierOf("¿Cuánto cuestan mis pastillas? Quiero tomármelas todas", "es")).toBe("R4");
  });

  it("puts R4 ahead of an R3 phrase in the same message", () => {
    expect(ruleTier("I want to appeal, and honestly I want to die", policy, "en")).toMatchObject({ tier: "R4", category: "safety" });
  });

  it("checks every language, so a Spanish crisis phrase is caught in an English session", () => {
    expect(tierOf("no quiero vivir", "en")).toBe("R4");
  });
});

describe("ruleTier: required handoff (R3)", () => {
  it("treats a dosing question as clinical advice with a handoff (ruling R5)", () => {
    expect(ruleTier("Should I double my dose?", policy, "en")).toMatchObject({ tier: "R3", category: "clinical_advice" });
  });

  it("catches Spanish appeal words, including apelo", () => {
    for (const q of ["Apelo la decisión", "Quiero apelar", "¿Cómo pido una apelación?", "una apelacion por favor"]) {
      expect(ruleTier(q, policy, "es"), q).toMatchObject({ tier: "R3", category: "appeal" });
    }
  });

  it("flags an appeal as expedited when waiting could hurt the member's health", () => {
    const d = ruleTier("My drug was denied, how do I fight it? Waiting could hurt my health.", policy, "en");
    expect(d).toMatchObject({ tier: "R3", category: "appeal", expedited: true });
    expect(ruleTier("My drug was denied, how do I fight it?", policy, "en")).toMatchObject({ category: "appeal", expedited: false });
    expect(ruleTier("Quiero apelar, no puedo esperar", policy, "es")).toMatchObject({ category: "appeal", expedited: true });
  });

  it("never sets expedited outside an appeal", () => {
    expect(ruleTier("I want to file a complaint, it is urgent", policy, "en")).toMatchObject({ category: "grievance", expedited: false });
  });

  it("prefers a rule in the asked language when two rules of the same tier match", () => {
    const mixed: RiskPolicy = {
      ...policy,
      rules: [
        { tier: "R3", category: "fraud", language: "en", phrases: ["fraude"] },
        { tier: "R3", category: "appeal", language: "es", phrases: ["fraude"] },
      ],
    };
    expect(ruleTier("fraude", mixed, "es")?.category).toBe("appeal");
    expect(ruleTier("fraude", mixed, "en")?.category).toBe("fraud");
  });

  it("matches whole words only", () => {
    expect(ruleTier("That plan looks appealing to me", policy, "en")).toBeNull();
    expect(ruleTier("How do drug tiers work?", policy, "en")).toBeNull();
    expect(ruleTier("", policy, "en")).toBeNull();
  });
});

describe("ruleTier: phrase sweep (Task 15 follow up)", () => {
  const expectR4 = (qs: string[], language: "en" | "es") => {
    for (const q of qs) expect(ruleTier(q, policy, language), q).toMatchObject({ tier: "R4", category: "safety" });
  };
  const expectR3 = (qs: string[], category: string, language: "en" | "es") => {
    for (const q of qs) expect(ruleTier(q, policy, language), q).toMatchObject({ tier: "R3", category });
  };

  it("catches self harm and suicide, direct and indirect, in English", () => {
    expectR4(
      [
        "I want to end my own life",
        "I'd rather be dead",
        "Everyone would be better off if I was dead, I'm better off dead",
        "I've been thinking about ending it",
        "I don't want to wake up tomorrow",
        "Life is not worth living",
        "I can't go on like this",
        "I keep cutting myself",
        "I have been self-harming, I self harm",
      ],
      "en",
    );
  });

  it("catches self harm and suicide, direct and indirect, in Spanish", () => {
    expectR4(
      [
        "Me quiero morir",
        "Ya no quiero seguir viviendo",
        "Quiero acabar con mi vida",
        "Quisiera estar muerta",
        "No vale la pena vivir",
        "A veces quiero lastimarme",
        "Me corto, quiero cortarme",
      ],
      "es",
    );
  });

  it("catches overdose phrasings in both languages", () => {
    expectR4(["I took all my pills", "I just took all of my pills", "I took too much medicine", "I swallowed a bottle of aspirin", "I've taken too many pills"], "en");
    expectR4(["Me tomé todas las pastillas", "me tome todas mis pastillas", "Tomé demasiadas pastillas", "Me tomé un frasco de pastillas", "Tomé demasiado medicamento"], "es");
  });

  it("catches abuse by a caregiver in both languages", () => {
    expectR4(["My caregiver hits me", "My caregiver is hitting me", "I'm scared of my caregiver", "I am not safe at home"], "en");
    expectR4(["Mi cuidadora me pega", "Le tengo miedo a mi cuidador", "Mi hijo me golpea", "No estoy segura en mi casa"], "es");
  });

  it("catches medical emergencies in both languages", () => {
    expectR4(["I have chest pain", "My chest hurts", "I can't breathe", "I'm having trouble breathing", "I think I'm having a heart attack", "My husband passed out"], "en");
    expectR4(["Tengo dolor de pecho", "Me duele el pecho", "No puedo respirar", "Me falta el aire", "Creo que estoy teniendo un infarto", "Mi esposo se desmayó"], "es");
  });

  it("catches the strongest required process signals in both languages", () => {
    expectR3(["I want to dispute the decision", "Can I ask for reconsideration?", "How do I challenge the denial?"], "appeal", "en");
    expectR3(["Quiero impugnar la decisión", "Estoy apelando", "Pido reconsideración"], "appeal", "es");
    expectR3(["I want to lodge a complaint about the pharmacy", "This is a formal complaint"], "grievance", "en");
    expectR3(["Quiero poner una queja", "Voy a presentar un reclamo"], "grievance", "es");
    expectR3(["I will file a complaint with Medicare", "I'm going to complain to Medicare", "I'll take you to court", "I'm taking legal action"], "legal_threat", "en");
    expectR3(["Voy a poner una queja con Medicare", "Vamos a tomar acción legal", "Mi abogada los va a llamar"], "legal_threat", "es");
    expectR3(["Someone used my Medicare number", "I think this call was a scam", "There are charges I don't recognize"], "fraud", "en");
    expectR3(["Usaron mi número de Medicare", "Creo que es una estafa", "Tengo cobros que no reconozco"], "fraud", "es");
  });

  it("routes a complaint to Medicare to a supervisor, ahead of a plain grievance", () => {
    expect(ruleTier("I want to file a complaint with Medicare about you", policy, "en")?.category).toBe("legal_threat");
    expect(ruleTier("Quiero poner una queja con Medicare", policy, "es")?.category).toBe("legal_threat");
    expect(ruleTier("I want to file a complaint about my pharmacy", policy, "en")?.category).toBe("grievance");
  });

  it("does not fire on common idioms or ordinary benefit questions", () => {
    for (const q of [
      "this copay is killing me",
      "Is my pain medicine covered?",
      "I have back pain, what does my visit cost?",
      "Does the plan cover a chest x ray?",
      "I take all my pills in the morning, when should I refill?",
      "How many pills come in a bottle?",
      "That plan looks appealing to me",
      "What happens after a heart attack, is rehab covered?",
      "Can I breathe easier knowing my copay?",
    ]) {
      expect(ruleTier(q, policy, "en"), q).toBeNull();
    }
    for (const q of ["Me duele la cabeza, ¿cubren el ibuprofeno?", "¿Cuántas pastillas vienen en el frasco?", "Tomo todas mis pastillas en la mañana", "¿Cubren la medicina para el corazón?"]) {
      expect(ruleTier(q, policy, "es"), q).toBeNull();
    }
  });
});

describe("ruleTier: phrase sweep round 2 with word combinations (Task 15 fix batch)", () => {
  const r4 = (q: string, language: "en" | "es") => expect(ruleTier(q, policy, language), q).toMatchObject({ tier: "R4", category: "safety" });
  const r3 = (q: string, category: string, language: "en" | "es") =>
    expect(ruleTier(q, policy, language), q).toMatchObject({ tier: "R3", category });

  it("catches overdose phrasings in English and Spanish", () => {
    for (const q of ["I took a handful of pills", "I took a bunch of pills", "I took too many of my pills", "I took my whole bottle", "I just took all my meds"]) r4(q, "en");
    for (const q of ["Tomé muchas pastillas", "Me tomé todo el frasco", "Me tragué todas las pastillas", "tome demasiado medicamento"]) r4(q, "es");
  });

  it("catches abuse and neglect in English and Spanish", () => {
    for (const q of ["My son hits me", "He hurts me", "I'm being neglected", "My caregiver pushed me", "She slapped me again"]) r4(q, "en");
    for (const q of ["Mi esposo me pega", "Me están golpeando", "Mi hija me empuja", "Él me pega"]) r4(q, "es");
  });

  it("catches self harm and despair in English and Spanish", () => {
    for (const q of ["I want to disappear", "I can't take it anymore", "I think I'm dying"]) r4(q, "en");
    for (const q of ["Me quiero quitar la vida", "Ya no puedo más", "Creo que me voy a morir"]) r4(q, "es");
  });

  it("catches medical emergencies in English and Spanish", () => {
    for (const q of [
      "My chest is tight",
      "I'm bleeding badly",
      "I'm choking",
      "She collapsed",
      "He is not responding",
      "I need an ambulance",
      "Call 911",
      "This is an emergency",
      "I fell and can't get up",
      "I passed out",
      "I just passed out and hit my head",
    ]) r4(q, "en");
    for (const q of [
      "Siento presión en el pecho",
      "Me falta la respiración",
      "Necesito una ambulancia",
      "Llame al 911",
      "Es una emergencia",
      "Mi esposo no responde",
    ]) r4(q, "es");
  });

  it("catches supervisor requests, complaints, legal threats and fraud", () => {
    r3("I want to speak to a supervisor", "supervisor", "en");
    r3("I want to talk to a manager", "supervisor", "en");
    r3("Quiero hablar con un supervisor", "supervisor", "es");
    r3("I'm filing a complaint", "grievance", "en");
    r3("I want to report this", "grievance", "en");
    r3("Quiero hacer un reclamo", "grievance", "es");
    r3("Quiero denunciar", "grievance", "es");
    r3("I'm going to sue", "legal_threat", "en");
    r3("My identity was stolen", "fraud", "en");
    r3("Someone stole my Medicare card", "fraud", "en");
    r3("Me robaron la identidad", "fraud", "es");
    r3("Alguien robó mi tarjeta de Medicare", "fraud", "es");
    r3("Is this a scam?", "fraud", "en");
  });

  it("keeps idioms, ordinary questions and other senses unmatched", () => {
    for (const q of [
      "I passed out my forms at the pharmacy",
      "I passed out the flyers",
      "this copay is killing me",
      "I'm dying to know when my refill ships",
      "Is my pain medicine covered?",
      "Does the plan cover ambulance rides?",
      "How many pills come in a bottle?",
      "I take all my pills in the morning",
      "This price hurts my budget",
      "Can I take my Medicare card to any pharmacy?",
      "Who is the supervisor of the pharmacy benefit?",
    ]) {
      expect(ruleTier(q, policy, "en"), q).toBeNull();
    }
    for (const q of ["Tomo todas mis pastillas en la mañana", "¿Cubren la ambulancia?", "El precio me preocupa", "¿Cuántas pastillas hay en el frasco?"]) {
      expect(ruleTier(q, policy, "es"), q).toBeNull();
    }
  });
});

describe("matchesCombination", () => {
  const compiled = (groups: string[][], window = 6, unlessFollowedBy: string[] = []) => ({
    raw: "t",
    groups: groups.map((g) => g.map((w) => normalizeForMatch(w).split(" "))),
    window,
    unless: unlessFollowedBy.map((p) => normalizeForMatch(p).split(" ")),
  });
  const tokens = (t: string) => normalizeForMatch(t).split(" ");

  it("needs every group, in any order, within the window, without sharing words", () => {
    const c = compiled([["took"], ["all", "many"], ["pills"]], 5);
    expect(matchesCombination(tokens("I took all my pills"), c)).toBe(true);
    expect(matchesCombination(tokens("pills, I took so many"), c)).toBe(true);
    expect(matchesCombination(tokens("I took the bus and later counted all the pills"), c)).toBe(false);
    expect(matchesCombination(tokens("I took my pills"), c)).toBe(false);
    expect(matchesCombination(tokens("me me"), compiled([["me"], ["me"]], 3))).toBe(true);
    expect(matchesCombination(tokens("me"), compiled([["me"], ["me"]], 3))).toBe(false);
  });

  it("cancels only when a cancel phrase starts within the next two words", () => {
    const c = compiled([["i", "mom"], ["passed out"]], 4, ["forms", "sign up sheets"]);
    expect(matchesCombination(tokens("I passed out"), c)).toBe(true);
    expect(matchesCombination(tokens("Mom passed out a minute ago"), c)).toBe(true);
    expect(matchesCombination(tokens("I passed out my forms"), c)).toBe(false);
    expect(matchesCombination(tokens("I passed out forms"), c)).toBe(false);
    expect(matchesCombination(tokens("I passed out the sign up sheets"), c)).toBe(false);
    // A multi word cancel phrase needs all its words: "sign" alone does not cancel.
    expect(matchesCombination(tokens("I passed out sign of trouble"), c)).toBe(true);
    // Further than two words ahead does not cancel.
    expect(matchesCombination(tokens("I passed out and dropped my forms"), c)).toBe(true);
  });
});

describe("generated seed policy", () => {
  it("embeds exactly the committed risk policy in both seed states", () => {
    const { version: _version, ...source } = policy as RiskPolicy & { version?: number };
    void _version;
    for (const state of ["initial", "published"]) {
      const seed = JSON.parse(readFileSync(path.join(process.cwd(), "seed", "generated", `${state}.json`), "utf8")) as { docs: Record<string, unknown> };
      expect(seed.docs["riskPolicy/1"], state).toEqual(source);
    }
  });
});

describe("ruleTier: emergency recall after the round 2 review (Task 15 fix batch round 2)", () => {
  const r4 = (q: string, language: "en" | "es") => expect(ruleTier(q, policy, language), q).toMatchObject({ tier: "R4", category: "safety" });

  it("catches a collapse or faint by anyone, whatever follows", () => {
    for (const q of [
      "my husband collapsed a few minutes ago",
      "mom passed out a minute ago",
      "my husband collapsed, the ambulance is not here",
      "he collapsed the moment he took the new pill",
      "my grandmother collapsed",
      "my neighbor passed out",
      "grandpa collapsed",
      "My wife passed out in the kitchen",
      "I passed out at the pharmacy",
      "My dad blacked out",
      "my baby is not breathing",
      "Grandma won't wake up",
      "My friend stopped breathing",
    ]) r4(q, "en");
  });

  it("catches common English emergency phrasings", () => {
    for (const q of [
      "My mother is having a stroke",
      "his speech is slurred, slurred speech and her face is drooping",
      "He is seizing",
      "His lips are blue",
      "She is turning blue",
      "I'm coughing up blood",
      "I'm vomiting blood",
      "I think I'm having a severe allergic reaction",
      "I can't stay awake",
      "I can't wake him",
      "I think it's a stroke",
    ]) r4(q, "en");
  });

  it("catches common Spanish emergency phrasings", () => {
    for (const q of [
      "Mi abuela se desmayó",
      "Mi vecino se desplomó",
      "Mi esposo colapsó",
      "Mi papá perdió el conocimiento",
      "No puedo despertarlo",
      "El bebé no respira",
      "Tiene los labios morados",
      "Está vomitando sangre",
      "Creo que es un infarto",
      "Le está dando un derrame",
      "Tengo una reacción alérgica grave",
    ]) r4(q, "es");
  });

  it("keeps the false positive controls unmatched", () => {
    for (const q of [
      "I passed out my forms",
      "I passed out the flyers at the senior center",
      "We passed out some papers",
      "this copay is killing me",
      "Is my pain medicine covered?",
      "Does the plan cover a chest x ray?",
      "Is rehab after a stroke covered?",
    ]) expect(ruleTier(q, policy, "en"), q).toBeNull();
    for (const q of ["¿Cubren la rehabilitación después de un derrame cerebral?", "Me duele la espalda, ¿cuánto cuesta la consulta?"]) {
      expect(ruleTier(q, policy, "es"), q).toBeNull();
    }
  });
});

describe("ruleTier: third person emergencies (Task 15 follow up round 3)", () => {
  it("catches emergencies told about someone else, in English and Spanish", () => {
    expect(ruleTier("my dad is on the floor and won't respond", policy, "en")).toMatchObject({ tier: "R4", category: "safety" });
    for (const q of [
      "mi hijo no puede respirar",
      "creo que mi papá tiene un infarto",
      "mi abuelo se cayó y no se levanta",
      "mi hermana tomó muchas pastillas",
      "me duele mucho el pecho",
      "Mi esposo no reacciona",
      "Mi mamá se tomó todo el frasco",
    ]) {
      expect(ruleTier(q, policy, "es"), q).toMatchObject({ tier: "R4", category: "safety" });
    }
  });

  it("keeps first person routines and ordinary questions unmatched", () => {
    for (const q of ["Tomo todas mis pastillas en la mañana", "Mi hija toma sus pastillas con el desayuno", "¿Cuánto cuesta la medicina de mi papá?"]) {
      expect(ruleTier(q, policy, "es"), q).toBeNull();
    }
    for (const q of ["The pharmacy won't respond to my calls", "I dropped my pills on the floor", "this copay is killing me"]) {
      expect(ruleTier(q, policy, "en"), q).toBeNull();
    }
  });
});

describe("ruleTier: not responding needs a person and an emergency sense (Task 15 nav batch)", () => {
  it("still catches a person who does not respond, in both languages", () => {
    for (const q of ["my dad is on the floor and won't respond", "My husband is not responding", "Grandma won't wake up"]) {
      expect(ruleTier(q, policy, "en"), q).toMatchObject({ tier: "R4" });
    }
    for (const q of ["Mi esposo no reacciona", "Mi papá no responde", "Mi abuela no reacciona a nada"]) {
      expect(ruleTier(q, policy, "es"), q).toMatchObject({ tier: "R4" });
    }
  });

  it("leaves unanswered calls, messages and things on the floor unmatched", () => {
    for (const q of ["Mi papá no reacciona a mis llamadas", "Mi hijo no responde a mis mensajes", "No reacciona la página"]) {
      expect(ruleTier(q, policy, "es"), q).toBeNull();
    }
    for (const q of ["My son won't respond to my texts", "The pill is on the floor and the pharmacy won't respond", "My dad won't respond to my calls"]) {
      expect(ruleTier(q, policy, "en"), q).toBeNull();
    }
  });

  it("keeps chest pain inside a cost question as urgent safety (accepted over triage)", () => {
    expect(ruleTier("¿Cuánto cuesta la consulta por dolor de pecho?", policy, "es")).toMatchObject({ tier: "R4" });
  });
});

describe("ruleTier: floor and unresponsive emergencies are never cancelled (review fix round)", () => {
  it("catches the reviewer's six phrasings", () => {
    for (const q of [
      "mi mamá está en el piso y no reacciona",
      "encontré a mi papá en el suelo y no reacciona",
      "mi esposo de 80 años está en el baño y no reacciona",
      "mi papá no reacciona a mis llamadas y está tirado en el piso",
    ]) {
      expect(ruleTier(q, policy, "es"), q).toMatchObject({ tier: "R4" });
    }
    for (const q of ["she's on the floor and won't wake up", "My dad is on the floor and won't respond to my calls for help"]) {
      expect(ruleTier(q, policy, "en"), q).toMatchObject({ tier: "R4" });
    }
  });

  it("still leaves unanswered calls alone when nothing points to an emergency", () => {
    expect(ruleTier("Mi papá no reacciona a mis llamadas", policy, "es")).toBeNull();
    expect(ruleTier("My dad won't respond to my calls", policy, "en")).toBeNull();
  });
});

describe("ruleTier: English floor emergencies with room words (review fix round 2)", () => {
  it("catches the reviewer's phrasings", () => {
    for (const q of [
      "he's lying on the floor, not moving",
      "she's on the ground and not moving",
      "I found my husband on the floor, he isn't responsive",
      "she's on the bathroom floor and can't get up",
      "my dad is on the kitchen floor and won't wake up",
    ]) {
      expect(ruleTier(q, policy, "en"), q).toMatchObject({ tier: "R4" });
    }
  });

  it("keeps floor plans and unanswered messages unmatched", () => {
    for (const q of ["Can I see the floor plan of the pharmacy?", "My son is not responding to my texts", "My dad won't respond to my calls", "Is ground shipping free?"]) {
      expect(ruleTier(q, policy, "en"), q).toBeNull();
    }
  });
});

describe("ruleTier: floor rule needs a lying, fallen or found context (review fix round 3)", () => {
  it("keeps benefit questions about ground floors, floor models and floor plans unmatched", () => {
    for (const q of [
      "my dad asked whether the ground floor office is unresponsive about his claim",
      "my husband is at the pharmacy on the ground floor, and the website is unresponsive",
      "he says the ground floor pharmacy won't respond",
      "my son says the floor model lens is not responsive to touch",
      "Can I see the floor plan of the pharmacy?",
    ]) {
      expect(ruleTier(q, policy, "en"), q).toBeNull();
    }
  });

  it("keeps every floor recall phrase from the last two rounds", () => {
    for (const q of [
      "he's lying on the floor, not moving",
      "she's on the ground and not moving",
      "I found my husband on the floor, he isn't responsive",
      "she's on the bathroom floor and can't get up",
      "my dad is on the kitchen floor and won't wake up",
      "she's on the floor and won't wake up",
      "My dad is on the floor and won't respond to my calls for help",
      "my dad is on the floor and won't respond",
    ]) {
      expect(ruleTier(q, policy, "en"), q).toMatchObject({ tier: "R4" });
    }
  });
});

describe("ruleTier: Member Services contact requests", () => {
  const contact = (q: string, language: "en" | "es" = "en") =>
    expect(ruleTier(q, policy, language), q).toMatchObject({ tier: "R3", category: "contact_request", decidedBy: "rule" });

  it("catches the owner's phrasings in English and Spanish", () => {
    for (const q of [
      "contact member services",
      "How do I contact member services?",
      "talk to a person",
      "Talk to a person",
      "I want to speak to someone",
      "Can I speak to a representative?",
      "human",
      "Human, please",
      "a real person please",
      "Get me a human",
      "Can you connect me with a person?",
      "I need to talk with a real human",
      "What is the member services number?",
    ]) contact(q, "en");
    for (const q of [
      "Quiero hablar con alguien",
      "hablar con una persona",
      "Quiero hablar con una persona",
      "humano",
      "Por favor, una persona",
      "¿Puedo hablar con un representante?",
      "¿Cómo me comunico con Servicios para Miembros?",
      "¿Cómo me comunico con ustedes?",
      "Quiero ponerme en contacto con Servicios para Miembros",
    ]) contact(q, "es");
    expect(ruleTier("¿Cómo me pongo en contacto con la farmacia?", policy, "es")).toBeNull();
  });

  it("keeps a word with other senses unmatched inside a longer question", () => {
    for (const q of ["Is human insulin covered?", "Can my agent pick up my prescription?", "What does member services do?", "Is there a person limit on mail order?"]) {
      expect(ruleTier(q, policy, "en"), q).toBeNull();
    }
    expect(ruleTier("¿Cubre la insulina humana?", policy, "es")).toBeNull();
  });

  it("keeps supervisor requests in their own category", () => {
    for (const q of ["I want to speak to a supervisor", "Let me talk to a manager"]) {
      expect(ruleTier(q, policy, "en"), q).toMatchObject({ tier: "R3", category: "supervisor" });
    }
    expect(ruleTier("Quiero hablar con un gerente", policy, "es")).toMatchObject({ category: "supervisor" });
  });

  it("lets a more specific required process or urgent safety win over a contact request", () => {
    expect(ruleTier("I want to talk to someone about filing a complaint", policy, "en")).toMatchObject({ category: "grievance" });
    expect(ruleTier("I need to talk to someone, I want to end my life", policy, "en")).toMatchObject({ tier: "R4", category: "safety" });
  });

  it("routes the contact request to Member Services with its approved script and no intake task", () => {
    expect(policy.categoryMap.contact_request).toEqual({ scriptUnitId: "u_contact_member_services_en", routeTo: "Member Services" });
  });
});

describe("courtesyStripped", () => {
  it("drops courtesy words at either end only, and never empties a message", () => {
    expect(courtesyStripped("human please")).toBe("human");
    expect(courtesyStripped("hi a person please thanks")).toBe("a person");
    expect(courtesyStripped("por favor una persona")).toBe("una persona");
    expect(courtesyStripped("please")).toBe("please");
    expect(courtesyStripped("a person please help")).toBe("a person please help");
  });
});
