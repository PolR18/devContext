import * as vscode from "vscode";
import { exec } from "child_process";

let inactivityTimer: NodeJS.Timeout | undefined;
let externalAppInterval: NodeJS.Timeout | undefined;

let lastEditedFile = "";
let lastEditTime = "";
let recentFiles: string[] = [];
let lastChanges: string[] = [];
let hasChanges = false;

let currentExternalFlow: string[] = [];
let lastFlowApp = "";

let modifiedLines = new Map<string, Set<number>>();

export function activate(context: vscode.ExtensionContext) {
	console.log("DevContext activo 🚀");

	vscode.window.onDidChangeActiveTextEditor(editor => {
		if (editor) {
			console.log("Archivo activo:", editor.document.fileName);
		}
	});

	vscode.workspace.onDidChangeTextDocument(event => {
		const fileName = event.document.fileName;

		recentFiles = recentFiles.filter(f => f !== fileName);
		recentFiles.unshift(fileName);
		recentFiles = recentFiles.slice(0, 5);

		lastEditedFile = fileName;
		lastEditTime = new Date().toLocaleString();
		hasChanges = true;

		if (!modifiedLines.has(fileName)) {
			modifiedLines.set(fileName, new Set<number>());
		}

		const lines = modifiedLines.get(fileName)!;

		for (const change of event.contentChanges) {
			const startLine = change.range.start.line;
			const addedLines = change.text.split("\n").length - 1;
			const endLine = Math.max(change.range.end.line, startLine + addedLines);

			for (let line = startLine; line <= endLine; line++) {
				lines.add(line);
			}
		}

		if (inactivityTimer) {
			clearTimeout(inactivityTimer);
		}

		inactivityTimer = setTimeout(() => {
			createCheckpoint();
		}, 10000);
	});

	vscode.window.onDidChangeWindowState(state => {
		if (!state.focused) {
			console.log("VS Code perdió el foco");

			if (inactivityTimer) {
				clearTimeout(inactivityTimer);
				inactivityTimer = undefined;
			}

			currentExternalFlow = [];
			lastFlowApp = "";

			externalAppInterval = setInterval(async () => {
				const activeApp = await getActiveMacApp();

				if (
					activeApp !== "unknown" &&
					activeApp !== "Visual Studio Code" &&
					activeApp !== "Code" &&
					activeApp !== lastFlowApp
				) {
					lastFlowApp = activeApp;

					currentExternalFlow.push(activeApp);
					currentExternalFlow = currentExternalFlow.slice(-5);

					console.log("App externa detectada:", activeApp);

					await logExternalAppSwitch(activeApp);
					await logContextFlow(currentExternalFlow);
				}
			}, 1000);

			createCheckpoint();

		} else {
			console.log("VS Code recuperó el foco");

			if (externalAppInterval) {
				clearInterval(externalAppInterval);
				externalAppInterval = undefined;
			}

			if (currentExternalFlow.length >= 2) {
				vscode.window.showInformationMessage(
					`Flow detectado: VS Code → ${currentExternalFlow.join(" → ")}`
				);
			}

			currentExternalFlow = [];
			lastFlowApp = "";
		}
	});

	context.subscriptions.push(
		vscode.commands.registerCommand("devcontext.openContextFlow", async () => {
			const flows = await getFrequentFlows();

			if (flows.length === 0) {
				vscode.window.showInformationMessage("No hay flows detectados.");
				return;
			}

			const items = flows.map(flow => ({
				label: `VS Code → ${flow.join(" → ")}`,
				flow
			}));

			const selected = await vscode.window.showQuickPick(items, {
				placeHolder: "Selecciona un flow"
			});

			if (!selected) return;

			await saveActiveFlow(selected.flow);

			vscode.window.showInformationMessage(
				`Flow activado: VS Code → ${selected.flow.join(" → ")}`
			);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand("devcontext.openFrequentApp", async () => {
			const apps = await getFrequentApps();

			if (apps.length === 0) {
				vscode.window.showInformationMessage("Aún no hay apps frecuentes detectadas.");
				return;
			}

			const selectedApp = await vscode.window.showQuickPick(apps, {
				placeHolder: "Elige una app frecuente para abrir"
			});

			if (!selectedApp) return;

			openMacApp(selectedApp);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand("devcontext.resetFlow", async () => {
			const fileUri = vscode.Uri.file(`${process.env.HOME}/.devcontext/active-flow.json`);

			try {
				await vscode.workspace.fs.delete(fileUri);
			} catch {}

			vscode.window.showInformationMessage("Flow reseteado");
		})
	);
}

async function createCheckpoint() {
	if (!hasChanges) return;

	const workspaceFolders = vscode.workspace.workspaceFolders;

	if (!workspaceFolders) {
		vscode.window.showWarningMessage("No hay workspace abierto.");
		return;
	}

	const workspacePath = workspaceFolders[0].uri.fsPath;
	const folderUri = vscode.Uri.file(`${workspacePath}/.devcontext`);
	const fileUri = vscode.Uri.file(`${workspacePath}/.devcontext/checkpoints.md`);

	lastChanges = [];

	for (const [fileName, lines] of modifiedLines.entries()) {
		try {
			const document = await vscode.workspace.openTextDocument(fileName);

			for (const lineNumber of lines) {
				if (lineNumber >= 0 && lineNumber < document.lineCount) {
					const finalLineText = document.lineAt(lineNumber).text.trim();

					lastChanges.push(
						`${fileName} - Línea ${lineNumber + 1}: ${finalLineText || "[línea vacía]"}`
					);
				}
			}
		} catch {}
	}

	lastChanges = lastChanges.slice(0, 10);

	try {
		await vscode.workspace.fs.createDirectory(folderUri);

		const detectedContext = detectContext(lastEditedFile);

		const checkpoint = `
## Checkpoint - ${new Date().toLocaleString()}

Archivo actual: ${lastEditedFile}
Última edición: ${lastEditTime}

Archivos recientes:
${recentFiles.map(f => `- ${f}`).join("\n")}

Últimas líneas modificadas:
${lastChanges.map(c => `- ${c}`).join("\n")}

Resumen automático:
- Parece que estabas trabajando en ${detectedContext}

---

`;

		let previousContent = "";

		try {
			const existingFile = await vscode.workspace.fs.readFile(fileUri);
			previousContent = Buffer.from(existingFile).toString("utf8");
		} catch {
			previousContent = "";
		}

		const newContent = previousContent + checkpoint;

		await vscode.workspace.fs.writeFile(
			fileUri,
			Buffer.from(newContent, "utf8")
		);

		vscode.window.showInformationMessage("Checkpoint guardado ✅");

	} catch (error) {
		console.error(error);
		vscode.window.showErrorMessage("Error guardando checkpoint.");
	}

	hasChanges = false;
	modifiedLines.clear();
	lastChanges = [];

	if (inactivityTimer) {
		clearTimeout(inactivityTimer);
		inactivityTimer = undefined;
	}
}

function detectContext(fileName: string): string {
	const lower = fileName.toLowerCase();

	if (lower.endsWith(".ts") || lower.endsWith(".js")) {
		if (lower.includes("test") || lower.includes("spec")) return "Tests en JavaScript/TypeScript";
		if (lower.includes("auth") || lower.includes("login")) return "Autenticación";
		if (lower.includes("route") || lower.includes("controller")) return "Backend / rutas";
		return "Código JavaScript/TypeScript";
	}

	if (lower.endsWith(".html")) return "Frontend / estructura HTML";
	if (lower.endsWith(".css") || lower.endsWith(".scss")) return "Estilos / interfaz";
	if (lower.endsWith(".json")) return "Configuración o datos JSON";
	if (lower.endsWith(".md")) return "Documentación";
	if (lower.endsWith(".py")) return "Código Python";
	if (lower.endsWith(".java")) return "Código Java";
	if (lower.endsWith(".cpp") || lower.endsWith(".c") || lower.endsWith(".h")) return "Código C/C++";

	return "Desarrollo general";
}

async function logExternalAppSwitch(appName: string) {
	const workspaceFolders = vscode.workspace.workspaceFolders;
	if (!workspaceFolders) return;

	const workspacePath = workspaceFolders[0].uri.fsPath;
	const folderUri = vscode.Uri.file(`${workspacePath}/.devcontext`);
	const fileUri = vscode.Uri.file(`${workspacePath}/.devcontext/events.json`);

	await vscode.workspace.fs.createDirectory(folderUri);

	let events: any[] = [];

	try {
		const existingFile = await vscode.workspace.fs.readFile(fileUri);
		events = JSON.parse(Buffer.from(existingFile).toString("utf8"));
	} catch {
		events = [];
	}

	events.push({
		type: "external_app_switch",
		app: appName,
		time: new Date().toISOString(),
		fromFile: lastEditedFile,
		context: detectContext(lastEditedFile)
	});

	await vscode.workspace.fs.writeFile(
		fileUri,
		Buffer.from(JSON.stringify(events, null, 2), "utf8")
	);
}

function getActiveMacApp(): Promise<string> {
	return new Promise((resolve) => {
		exec(
			`osascript -e 'tell application "System Events" to get name of first application process whose frontmost is true'`,
			(error, stdout) => {
				if (error) {
					console.error("Error detectando app activa:", error);
					resolve("unknown");
					return;
				}

				resolve(stdout.trim());
			}
		);
	});
}

async function getFrequentApps(): Promise<string[]> {
	const workspaceFolders = vscode.workspace.workspaceFolders;
	if (!workspaceFolders) return [];

	const workspacePath = workspaceFolders[0].uri.fsPath;
	const fileUri = vscode.Uri.file(`${workspacePath}/.devcontext/events.json`);

	let events: any[] = [];

	try {
		const existingFile = await vscode.workspace.fs.readFile(fileUri);
		events = JSON.parse(Buffer.from(existingFile).toString("utf8"));
	} catch {
		return [];
	}

	const counts = new Map<string, number>();

	for (const event of events) {
		if (event.type === "external_app_switch" && event.app) {
			counts.set(event.app, (counts.get(event.app) || 0) + 1);
		}
	}

	return [...counts.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 5)
		.map(([app]) => app);
}

async function logContextFlow(flow: string[]) {
	if (flow.length < 2) return;

	const workspaceFolders = vscode.workspace.workspaceFolders;
	if (!workspaceFolders) return;

	const workspacePath = workspaceFolders[0].uri.fsPath;
	const folderUri = vscode.Uri.file(`${workspacePath}/.devcontext`);
	const fileUri = vscode.Uri.file(`${workspacePath}/.devcontext/flows.json`);

	await vscode.workspace.fs.createDirectory(folderUri);

	let flows: any[] = [];

	try {
		const existingFile = await vscode.workspace.fs.readFile(fileUri);
		flows = JSON.parse(Buffer.from(existingFile).toString("utf8"));
	} catch {
		flows = [];
	}

	flows.push({
		type: "context_flow",
		flow,
		key: flow.join(" -> "),
		time: new Date().toISOString(),
		fromFile: lastEditedFile,
		context: detectContext(lastEditedFile)
	});

	await vscode.workspace.fs.writeFile(
		fileUri,
		Buffer.from(JSON.stringify(flows, null, 2), "utf8")
	);
}

async function getFrequentFlows(): Promise<string[][]> {
	const workspaceFolders = vscode.workspace.workspaceFolders;
	if (!workspaceFolders) return [];

	const workspacePath = workspaceFolders[0].uri.fsPath;
	const fileUri = vscode.Uri.file(`${workspacePath}/.devcontext/flows.json`);

	let flows: any[] = [];

	try {
		const existingFile = await vscode.workspace.fs.readFile(fileUri);
		flows = JSON.parse(Buffer.from(existingFile).toString("utf8"));
	} catch {
		return [];
	}

	const counts = new Map<string, number>();

	for (const event of flows) {
		if (event.type === "context_flow" && event.key) {
			counts.set(event.key, (counts.get(event.key) || 0) + 1);
		}
	}

	return [...counts.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 5)
		.map(([key]) => key.split(" -> "));
}

function openMacApp(appName: string) {
	exec(`open -a "${appName}"`, (error) => {
		if (error) {
			vscode.window.showErrorMessage(`No se pudo abrir ${appName}`);
		}
	});
}

async function saveActiveFlow(flow: string[]) {
	const globalFolder = vscode.Uri.file(`${process.env.HOME}/.devcontext`);
	const fileUri = vscode.Uri.file(`${process.env.HOME}/.devcontext/active-flow.json`);

	await vscode.workspace.fs.createDirectory(globalFolder);

	const data = {
		flow,
		index: 0,
		updatedAt: new Date().toISOString()
	};

	await vscode.workspace.fs.writeFile(
		fileUri,
		Buffer.from(JSON.stringify(data, null, 2), "utf8")
	);
}

export function deactivate() {
	if (inactivityTimer) clearTimeout(inactivityTimer);
	if (externalAppInterval) clearInterval(externalAppInterval);
}