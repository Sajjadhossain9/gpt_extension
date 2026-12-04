export const IGNORE_SELECTORS = [
  '[data-timer]', '[role="timer"]', '.timer', '.countdown', '#timer', '#countdown',
  '[class*="countdown" i]', '[id*="countdown" i]'
];

// Detection presets. "auto" needs no selectors. "demo" matches demo/quiz.html.
// No ICSBook preset is included because its page structure was not supplied:
// use "auto", or paste one question's HTML to get exact selectors for "custom".
export const PRESETS = {
  auto: {
    label: 'Auto-detect (radio buttons / ARIA)',
    config: { ignoreSelectors: IGNORE_SELECTORS }
  },
  demo: {
    label: 'Local demo quiz',
    config: {
      containerSelector: '#quiz',
      questionSelector: '#question-text',
      choiceSelector: '#choices .choice',
      choiceTextSelector: '.choice-text',
      ignoreSelectors: IGNORE_SELECTORS
    }
  },
  custom: { label: 'Custom JSON', config: null }
};

export const CUSTOM_TEMPLATE = JSON.stringify({
  containerSelector: '.question-card',
  questionSelector: '.question-text',
  choiceSelector: '.options .option',
  choiceTextSelector: '.option-text',
  ignoreSelectors: IGNORE_SELECTORS
}, null, 2);
