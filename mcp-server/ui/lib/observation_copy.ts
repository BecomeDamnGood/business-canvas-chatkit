import { reasons, type Reason } from "../../src/shared/widget_observation.js";

// The controls must also work if the normal translation payload failed.
type Copy = [string, string, string, string, string, string, string, string, string, string, string, string];
const labels: Record<string, Copy> = {
  en: ["Share session diagnostics (views, actions, timing and errors, no text)", "Stopping here? Share why", "Send reason", "Thank you", "Could not send", "Too little time", "Unclear instructions", "Technical issue", "Just exploring", "Not relevant", "Continuing later", "Other"],
  nl: ["Sessiediagnostiek delen (weergaven, acties, tijden en fouten, geen tekst)", "Stop je hier? Vertel waarom", "Reden versturen", "Bedankt", "Versturen mislukt", "Te weinig tijd", "Uitleg onduidelijk", "Technisch probleem", "Ik keek alleen even", "Niet relevant", "Ik ga later verder", "Anders"],
  de: ["Sitzungsdaten teilen (Ansichten, Aktionen, Zeiten, Fehler, kein Text)", "Warum hörst du auf?", "Grund senden", "Danke", "Senden fehlgeschlagen", "Zu wenig Zeit", "Unklare Anleitung", "Technisches Problem", "Nur umgesehen", "Nicht relevant", "Später weiter", "Anderes"],
  fr: ["Partager le diagnostic (vues, actions, durées et erreurs, sans texte)", "Pourquoi vous arrêter ici ?", "Envoyer", "Merci", "Échec de l’envoi", "Manque de temps", "Consignes peu claires", "Problème technique", "Simple découverte", "Pas pertinent", "Je reprendrai plus tard", "Autre"],
  es: ["Compartir diagnóstico (vistas, acciones, tiempos y errores, sin texto)", "¿Por qué paras aquí?", "Enviar", "Gracias", "Error de envío", "Poco tiempo", "Instrucciones poco claras", "Problema técnico", "Solo exploraba", "No es relevante", "Continuaré después", "Otro"],
  it: ["Condividi diagnostica (viste, azioni, tempi ed errori, senza testo)", "Perché ti fermi qui?", "Invia", "Grazie", "Invio non riuscito", "Poco tempo", "Istruzioni poco chiare", "Problema tecnico", "Solo curiosità", "Non pertinente", "Continuo più tardi", "Altro"],
  pt: ["Compartilhar diagnóstico (telas, ações, tempos e erros, sem texto)", "Por que parar aqui?", "Enviar", "Obrigado", "Falha ao enviar", "Pouco tempo", "Instruções confusas", "Problema técnico", "Só explorando", "Não é relevante", "Continuo depois", "Outro"],
  hu: ["Diagnosztika megosztása (nézetek, műveletek, idők, hibák, szöveg nélkül)", "Miért állsz meg itt?", "Küldés", "Köszönjük", "Sikertelen küldés", "Kevés idő", "Nem világos útmutató", "Technikai hiba", "Csak körülnéztem", "Nem releváns", "Később folytatom", "Más"],
  id: ["Bagikan diagnostik (tampilan, tindakan, waktu dan kesalahan, tanpa teks)", "Mengapa berhenti di sini?", "Kirim", "Terima kasih", "Gagal mengirim", "Waktu terbatas", "Petunjuk kurang jelas", "Masalah teknis", "Hanya melihat", "Tidak relevan", "Lanjut nanti", "Lainnya"],
  ru: ["Делиться диагностикой (экраны, действия, время и ошибки, без текста)", "Почему вы остановились?", "Отправить", "Спасибо", "Ошибка отправки", "Мало времени", "Непонятные инструкции", "Техническая ошибка", "Просто смотрю", "Неактуально", "Продолжу позже", "Другое"],
  ja: ["診断情報を共有（画面、操作、時間、エラー。入力内容は除く）", "ここでやめる理由は？", "送信", "ありがとうございます", "送信できませんでした", "時間がない", "説明が不明瞭", "技術的な問題", "見ているだけ", "関係がない", "後で続ける", "その他"],
  ko: ["진단 정보 공유 (화면, 동작, 시간, 오류, 입력 내용 제외)", "여기서 멈추는 이유는 무엇인가요?", "보내기", "감사합니다", "전송 실패", "시간 부족", "설명이 불분명함", "기술적 문제", "둘러보는 중", "관련 없음", "나중에 계속", "기타"],
  zh: ["分享诊断信息（页面、操作、时间和错误，不含输入文本）", "为什么在这里停止？", "发送", "谢谢", "发送失败", "时间不足", "说明不清楚", "技术问题", "只是看看", "不相关", "稍后继续", "其他"],
  ar: ["مشاركة التشخيص (العروض والإجراءات والوقت والأخطاء، دون النصوص)", "لماذا تتوقف هنا؟", "إرسال", "شكرًا", "تعذر الإرسال", "ضيق الوقت", "التعليمات غير واضحة", "مشكلة تقنية", "أستكشف فقط", "غير ذي صلة", "سأتابع لاحقًا", "أخرى"],
  hi: ["निदान साझा करें (स्क्रीन, क्रियाएँ, समय और त्रुटियाँ, बिना टेक्स्ट)", "यहाँ क्यों रुक रहे हैं?", "भेजें", "धन्यवाद", "भेजना विफल", "समय कम है", "निर्देश स्पष्ट नहीं", "तकनीकी समस्या", "बस देख रहा हूँ", "प्रासंगिक नहीं", "बाद में जारी रखूँगा", "अन्य"],
};

export function observationLabels(lang: string) {
  const [disclosure, question, send, thanks, failed, ...choices] = labels[lang.split(/[-_]/)[0]] ?? labels.en;
  return { disclosure, question, send, thanks, failed, choices: reasons.map((reason: Reason, i) => ({reason, label: choices[i]})) };
}
