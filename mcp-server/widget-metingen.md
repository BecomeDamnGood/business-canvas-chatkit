# Welkomstscherm en Droom onderzoeken

## Begin bij het rapport

Open `/reports` en kies een periode waarin de versie met deze metingen actief was. De tabellen **Welcome screen** en **Dream** tonen unieke sessies. **All** telt sessies met een bijbehorende serverrespons. **No later step** telt daarbinnen de sessies zonder een verder gelegen stap in dezelfde periode. Bij Welkom betekent dat geen interactieve stap. Bij Droom betekent het geen Bestaansreden of verder gelegen stap. Ook een sessie die teruggaat naar een eerdere stap telt maar één keer. De rijen overlappen en de aantallen tellen dus niet op.

| Vraag | Meting | Grens van het bewijs |
|---|---|---|
| Heeft de widget iets gemeld? | Vergelijk serverresponsen met ontvangen widgetgegevens. | Opt-out, een geblokkeerd verzoek, een gesloten venster of een niet geladen widget zijn zonder andere gegevens niet te onderscheiden. |
| Kwam Start in beeld? | Positie bij opbouw, daarna minstens 50% van het knopoppervlak binnen het zichtbare gebied van een actief document. | Dit meet de geometrie van de widget. Het bewijst niet dat iemand keek of las. |
| Wat gebeurde er na de klik? | Klik, lokale blokkade, verzending, serverstatus, ontvangst, fout en volgende weergave. | Een ontbrekend vervolg kan een ontbrekende meting zijn. Controleer herhaalde pogingen in de tijdlijn. |
| Tot waar kwam iemand bij Droom? | Fase, aantal uitspraken, gestart concept, verzendactie, ingevulde beoordelingsvelden, ongeldige score en bevestigingsactie. | De widget rapporteert aantallen en codes. De inhoud wordt niet meegestuurd met deze metingen. |
| Waarom stopt iemand? | Alleen een verstuurde keuze bij **Stop je hier? Vertel waarom** levert een reden op. | Een fout, tijdsduur, gesloten pagina of onvoltooide oefening is geen opgegeven reden. Iemand kan later doorgaan. |

De kolom zonder verdere stap beschrijft de geselecteerde periode. Bekijk een ruimere periode om later vervolg te vinden. Bij 10.000 resultaatrijen of een mislukte query toont het dashboard geen gedeeltelijke diagnose. Kies dan een kortere periode.

## Controleer gebeurtenissen per sessie

De tijdlijnen zijn alleen via de lokale AWS-toegang beschikbaar. Voer na de build vanuit `mcp-server` de volgende opdracht uit voor de laatste 24 uur.

```bash
node scripts/widget-timeline.mjs 24
```

De uitvoer bevat één JSON-regel per sessie, met tijdelijke volgnummers voor deze export. `server` bevat de serverreacties. Elke lijst binnen `widgets` is één geladen widget. Een opnieuw geladen widget begint een eigen volgorde. De openbare rapportpagina bevat alleen totalen.

- `ordinal` ordent de gebeurtenissen binnen één widget. `gap` telt ontbrekende volgnummers, ook als het gekozen tijdvenster midden in de sessie begint.
- `widget_ms` is de tijd sinds het begin van de browsercontext. `elapsed_ms` en `visible_ms` hebben betrekking op de getoonde respons. De zichtbare tijd loopt zolang een gemeten onderdeel in beeld is en het document zichtbaar is. Meetpunten na 5, 15, 30, 60 en 120 seconden zijn momentopnamen. Gebruik het laatste meetpunt als ondergrens.
- `seq` verwijst bij een klik naar de respons waarop de knop stond. Bij een serverresultaat verwijst het naar de uitgegeven respons. De lokale `attempt` groepeert gebeurtenissen per poging. Een gedeelde `link` verbindt een actie uit de widget met de server op basis van actiecode en het willekeurige deel van de actie-ID. Ontbreekt die koppeling, dan volgt geen toewijzing op basis van tijd.
- `duration_ms` bij ontvangst meet de wachttijd vanaf de aanroep in de widget. `server_ms` meet de verwerking op de server. Deze klokken hebben verschillende startpunten.
- `feedback` bevat de verstuurde reden. `feedback_open` betekent alleen dat de vraag is geopend.

## Beheer en privacy

De widget stuurt kleine groepen gebeurtenissen onafhankelijk van de volgende canvasactie naar `/api/widget-observations`. Het eindpunt accepteert alleen bekende velden en bestaande, nog geldige sessies. CloudWatch ontvangt `widget_observation` met sessie-ID, een willekeurige widget-ID en de meetgegevens. De nieuwe gebeurtenissen bevatten geen invoertekst, bedrijfsnaam, individuele scores, IP-adres of browseridentificatie. Bestaande serverlogs vallen buiten deze instelling.

De schakelaar onder de kaart staat standaard aan, behalve bij Do Not Track, Global Privacy Control of een eerder vastgelegde uitschakeling binnen de browsersessie. Uitschakelen stopt verdere widgetmetingen en wist de nog niet verzonden wachtrij. De keuze blijft bewaard als de host sessieopslag toestaat. Met `WIDGET_DIAGNOSTICS=0` schakelt de server de widgetmetingen en de feedbackvraag uit.

Controleer bij ingebruikname of de gepubliceerde privacyverklaring en de bewaartermijn van de bestaande CloudWatch-loggroep deze metingen dekken. Test in ChatGPT of een welkomstweergave zonder klik in het rapport verschijnt. Een lokale test kan de netwerktoegang van de ChatGPT-host niet bevestigen.
