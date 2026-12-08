/**
 * Starts the "Generate certificates" GitHub Actions workflow (ASBTEC/certificates) when the certificate form is
 * answered. The form asks for the first row, the last row (rows of _certificate_history) and the mode.
 *
 * It is a standalone script (in the Automatitzacions shared drive, next to the form) that opens the form by FORM_ID;
 * it also works bound to the form. Setup, as automatitzacions@asbtec.cat:
 *   1. Set FORM_ID below (from the form URL .../forms/d/<FORM_ID>/edit).
 *   2. Project Settings > Script Properties: add GITHUB_TOKEN = the fine-grained token (only ASBTEC/certificates,
 *      permission "Actions: Read and write"). Optionally NOTIFY_EMAIL = who gets the result email (default: the
 *      account that owns the trigger).
 *   3. Run setupForm() once on the empty form to create its questions, and accept the permissions.
 *   4. Run installTrigger() once.
 *   5. Run testDispatchDev() to check the token and the connection (dev mode, emails only go to DEV_EMAIL).
 */

const GITHUB_REPOSITORY = 'ASBTEC/certificates';
const GITHUB_WORKFLOW = 'generate-certificates.yml';
const GITHUB_REF = 'master';
// Form "Generació de certificats" in the Automatitzacions shared drive
const FORM_ID = '1n-6qpCW4UAZAclaJU17I-M_O3snAVvnIe0UgO8BKxAQ';

// Exact titles of the form questions
const QUESTION_TITLES = {
  firstRow: 'Fila inicial',
  lastRow: 'Fila final',
  mode: 'Mode',
};

// Accepted answers of the mode question (lowercase) -> mode of the workflow
const MODES = {
  dev: 'dev', develop: 'dev',
  test: 'test',
  production: 'production', prod: 'production', 'producció': 'production', produccio: 'production',
};

/** The form this script belongs to: the container form if bound, otherwise FORM_ID. */
function getForm() {
  return FormApp.getActiveForm() || FormApp.openById(FORM_ID);
}

/**
 * Builds the questions of the form (title, rows, mode) and its settings: only signed-in asbtec.cat users, email of the
 * respondent collected. Run it once from the editor on an empty form; it removes any existing question.
 */
function setupForm() {
  const form = getForm();
  form.getItems().forEach(item => form.deleteItem(item));
  form.setTitle('Generació de certificats')
    .setDescription('Genera i envia els certificats de les files indicades de la pestanya _certificate_history. ' +
                    'dev: els correus van a DEV_EMAIL. test: van a TEST_EMAIL. production: puja a Drive, escriu al ' +
                    'full de càlcul i envia els certificats als destinataris reals.')
    .setRequireLogin(true)
    .setCollectEmail(true)
    .setAllowResponseEdits(false)
    .setConfirmationMessage('Petició rebuda. Rebràs un correu quan s\'hagi iniciat la generació.');

  const rowValidation = FormApp.createTextValidation()
    .setHelpText('Un número de fila (2 o més)')
    .requireNumberGreaterThanOrEqualTo(2)
    .build();
  form.addTextItem().setTitle(QUESTION_TITLES.firstRow).setHelpText('Primera fila de _certificate_history')
    .setRequired(true).setValidation(rowValidation);
  form.addTextItem().setTitle(QUESTION_TITLES.lastRow).setHelpText('Última fila de _certificate_history')
    .setRequired(true).setValidation(rowValidation);
  const mode = form.addMultipleChoiceItem().setTitle(QUESTION_TITLES.mode).setRequired(true);
  mode.setChoices(['dev', 'test', 'production'].map(value => mode.createChoice(value)));
  Logger.log('Form ready: ' + form.getPublishedUrl());
}

/** Creates the form submit trigger. Run it once from the editor. */
function installTrigger() {
  const form = getForm();
  ScriptApp.getProjectTriggers()
    .filter(trigger => trigger.getHandlerFunction() === 'onFormSubmit')
    .forEach(trigger => ScriptApp.deleteTrigger(trigger));
  ScriptApp.newTrigger('onFormSubmit').forForm(form).onFormSubmit().create();
  Logger.log('Trigger installed for form ' + form.getTitle());
}

/** Form submit trigger: reads the answer and starts the workflow. */
function onFormSubmit(e) {
  const answers = {};
  e.response.getItemResponses().forEach(itemResponse => {
    answers[itemResponse.getItem().getTitle().trim()] = String(itemResponse.getResponse()).trim();
  });

  let inputs;
  try {
    inputs = parseInputs(answers);
    dispatchWorkflow(inputs);
  } catch (error) {
    notify('ERROR: certificates not started', error.message + '\n\nAnswer: ' + JSON.stringify(answers));
    throw error;
  }
  notify('Certificates started: rows ' + inputs.first_row + '-' + inputs.last_row + ' (' + inputs.mode + ')',
         'The workflow has been started. Follow it at https://github.com/' + GITHUB_REPOSITORY +
         '/actions/workflows/' + GITHUB_WORKFLOW);
}

/** Validates the form answers and returns the workflow inputs. */
function parseInputs(answers) {
  Object.values(QUESTION_TITLES).forEach(title => {
    if (!(title in answers)) {
      throw new Error('The form has no answer for the question "' + title + '". Check QUESTION_TITLES.');
    }
  });
  const firstRow = answers[QUESTION_TITLES.firstRow];
  const lastRow = answers[QUESTION_TITLES.lastRow];
  if (!/^\d+$/.test(firstRow) || !/^\d+$/.test(lastRow)) {
    throw new Error('The rows must be positive integers, got "' + firstRow + '" and "' + lastRow + '"');
  }
  if (Number(firstRow) < 2 || Number(firstRow) > Number(lastRow)) {
    throw new Error('Need 2 <= first row <= last row, got ' + firstRow + ' and ' + lastRow);
  }
  const mode = MODES[answers[QUESTION_TITLES.mode].toLowerCase()];
  if (!mode) {
    throw new Error('Unknown mode "' + answers[QUESTION_TITLES.mode] + '". Use dev, test or production.');
  }
  return {first_row: firstRow, last_row: lastRow, mode: mode};
}

/** Sends the workflow_dispatch request. GitHub answers 204 No Content when the run is queued. */
function dispatchWorkflow(inputs) {
  const token = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!token) {
    throw new Error('Missing script property GITHUB_TOKEN');
  }
  const url = 'https://api.github.com/repos/' + GITHUB_REPOSITORY + '/actions/workflows/' + GITHUB_WORKFLOW +
              '/dispatches';
  const response = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    payload: JSON.stringify({ref: GITHUB_REF, inputs: inputs}),
    muteHttpExceptions: true,
  });
  const code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('GitHub answered ' + code + ': ' + response.getContentText());
  }
  Logger.log('Workflow dispatched (' + code + ') with ' + JSON.stringify(inputs));
}

function notify(subject, body) {
  const recipient = PropertiesService.getScriptProperties().getProperty('NOTIFY_EMAIL') ||
                    Session.getEffectiveUser().getEmail();
  MailApp.sendEmail(recipient, '[Certificats] ' + subject, body);
}

/** Manual test from the editor: starts a dev run (emails only go to DEV_EMAIL). Change the rows if needed. */
function testDispatchDev() {
  dispatchWorkflow({first_row: '878', last_row: '879', mode: 'dev'});
}
