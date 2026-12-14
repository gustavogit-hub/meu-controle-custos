(() => {
  "use strict";

  const STORAGE_KEY = "meucontrole-data-v1";
  const DEFAULT_EXPENSES = [
    "Aluguel", "Condomínio", "Taxa de obra", "Planejados",
    "Internet casa", "Internet celular", "Gás", "Energia",
    "Vaga do carro", "Carro Ford KA"
  ];
  const ICONS = ["⌂", "▦", "◇", "▤", "⌁", "▰", "♨", "ϟ", "P", "🚗"];
  const $ = (selector) => document.querySelector(selector);
  const monthPicker = $("#monthPicker");
  const expenseDialog = $("#expenseDialog");
  const purchaseDialog = $("#purchaseDialog");
  const expenseForm = $("#expenseForm");
  const purchaseForm = $("#purchaseForm");
  const today = new Date();
  let activeMonth = monthKey(today);
  let toastTimer;
  let data = loadData();
  let supabaseClient = null;
  let cloudUser = null;
  let cloudWriteInProgress = false;
  let lastCloudRefresh = 0;

  function monthKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  }

  function loadData() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      return {
        expenses: Array.isArray(saved.expenses) ? saved.expenses : [],
        purchases: Array.isArray(saved.purchases) ? saved.purchases : []
      };
    } catch (error) {
      console.error("Não foi possível ler os dados salvos.", error);
      return { expenses: [], purchases: [] };
    }
  }

  function saveData() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch (error) {
      console.error("Não foi possível salvar os dados.", error);
      showToast("Não foi possível salvar. Verifique o espaço disponível no navegador.");
      return false;
    }
    return true;
  }

  function copyData() {
    return JSON.parse(JSON.stringify(data));
  }

  function setCloudStatus(message, connected) {
    $("#cloudStatus").textContent = message;
    $("#cloudStatusDot").classList.toggle("connected", Boolean(connected));
    $("#accountButton").textContent = connected ? "Conta conectada" : "Conectar à nuvem";
    $("#authDialogTitle").textContent = connected ? "Conta conectada" : "Conectar à nuvem";
    $("#authFields").hidden = Boolean(connected);
    $("#signedInActions").hidden = !connected;
    $("#signedInEmail").textContent = connected ? cloudUser.email : "";
  }

  function setAuthMessage(message, type) {
    const element = $("#authMessage");
    element.textContent = message;
    element.className = `auth-message${type ? ` ${type}` : ""}`;
  }

  function openAuthDialog() {
    setAuthMessage("", "");
    if (!supabaseClient) {
      setAuthMessage("Configure a URL e a chave pública em supabase-config.js. Nunca use a chave secret/service_role.", "error");
    } else if (cloudUser) {
      setAuthMessage("Seus dados estão sincronizados com sua conta.", "success");
    }
    $("#authDialog").showModal();
  }

  function createCloudClient() {
    const config = window.MEUCONTROLE_SUPABASE;
    if (!config || !config.url || !config.publishableKey) return;
    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      setCloudStatus("Biblioteca de conexão indisponível", false);
      return;
    }
    try {
      supabaseClient = window.supabase.createClient(config.url, config.publishableKey);
      setCloudStatus("Dados salvos neste dispositivo", false);
      supabaseClient.auth.getSession().then(({ data: sessionData, error }) => {
        if (error) throw error;
        if (sessionData.session) return activateCloud(sessionData.session.user);
      }).catch((error) => {
        console.error("Não foi possível restaurar a sessão do Supabase.", error);
        setAuthMessage(error.message, "error");
        setCloudStatus("Não foi possível conectar à nuvem", false);
      });
    } catch (error) {
      console.error("Não foi possível iniciar o Supabase.", error);
      setCloudStatus("Confira a configuração do Supabase", false);
    }
  }

  function expenseFromCloud(row) {
    return {
      id: row.id,
      name: row.name,
      amount: Number(row.amount),
      dueDate: row.due_date,
      status: row.status,
      month: row.due_date.slice(0, 7)
    };
  }

  function purchaseFromCloud(row) {
    return {
      id: row.id,
      name: row.name,
      amount: Number(row.amount),
      date: row.purchase_date,
      month: row.purchase_date.slice(0, 7)
    };
  }

  function cloudExpense(item, userId) {
    return {
      id: item.id,
      user_id: userId,
      name: item.name,
      amount: Number(item.amount),
      due_date: item.dueDate,
      status: item.status
    };
  }

  function cloudPurchase(item, userId) {
    return {
      id: item.id,
      user_id: userId,
      name: item.name,
      amount: Number(item.amount),
      purchase_date: item.date
    };
  }

  async function upsertCloudRows(table, items, userId) {
    if (!items.length) return;
    const rows = table === "expenses"
      ? items.map((item) => cloudExpense(item, userId))
      : items.map((item) => cloudPurchase(item, userId));
    const { error } = await supabaseClient.from(table).upsert(rows);
    if (error) throw error;
  }

  function sameExpense(left, right) {
    return left.name === right.name
      && Number(left.amount) === Number(right.amount)
      && left.dueDate === right.dueDate
      && left.status === right.status;
  }

  function samePurchase(left, right) {
    return left.name === right.name
      && Number(left.amount) === Number(right.amount)
      && left.date === right.date;
  }

  async function activateCloud(user) {
    const [expenseResult, purchaseResult] = await Promise.all([
      supabaseClient.from("expenses").select("id,name,amount,due_date,status"),
      supabaseClient.from("purchases").select("id,name,amount,purchase_date")
    ]);
    if (expenseResult.error) throw expenseResult.error;
    if (purchaseResult.error) throw purchaseResult.error;

    const cloudExpenses = expenseResult.data.map(expenseFromCloud);
    const cloudPurchases = purchaseResult.data.map(purchaseFromCloud);
    const cloudExpenseById = new Map(cloudExpenses.map((item) => [item.id, item]));
    const cloudPurchaseById = new Map(cloudPurchases.map((item) => [item.id, item]));
    const localExpensesToUpload = data.expenses.filter((item) => {
      const saved = cloudExpenseById.get(item.id);
      return !saved || !sameExpense(item, saved);
    });
    const localPurchasesToUpload = data.purchases.filter((item) => {
      const saved = cloudPurchaseById.get(item.id);
      return !saved || !samePurchase(item, saved);
    });
    const pendingCount = localExpensesToUpload.length + localPurchasesToUpload.length;

    if (pendingCount && !window.confirm(
      `Encontrei ${pendingCount} registro(s) neste dispositivo que ainda não estão iguais aos da nuvem. ` +
      "Deseja enviar/atualizar esses registros na sua conta? Os demais registros da nuvem serão mantidos."
    )) {
      await supabaseClient.auth.signOut();
      cloudUser = null;
      setCloudStatus("Dados salvos neste dispositivo", false);
      setAuthMessage("Mantive os dados locais. Entre novamente quando quiser sincronizar.", "");
      render();
      return false;
    }

    await Promise.all([
      upsertCloudRows("expenses", localExpensesToUpload, user.id),
      upsertCloudRows("purchases", localPurchasesToUpload, user.id)
    ]);

    const expenseById = new Map(cloudExpenses.map((item) => [item.id, item]));
    const purchaseById = new Map(cloudPurchases.map((item) => [item.id, item]));
    localExpensesToUpload.forEach((item) => expenseById.set(item.id, item));
    localPurchasesToUpload.forEach((item) => purchaseById.set(item.id, item));
    data = {
      expenses: Array.from(expenseById.values()),
      purchases: Array.from(purchaseById.values())
    };
    if (!saveData()) throw new Error("Os dados vieram da nuvem, mas não puderam ser guardados neste dispositivo.");
    cloudUser = user;
    setCloudStatus("Sincronizado com a nuvem", true);
    setAuthMessage("Conectado. Suas alterações serão sincronizadas.", "success");
    render();
    return true;
  }

  async function refreshCloudData() {
    if (!cloudUser || cloudWriteInProgress || Date.now() - lastCloudRefresh < 2500) return;
    lastCloudRefresh = Date.now();
    try {
      const [expenseResult, purchaseResult] = await Promise.all([
        supabaseClient.from("expenses").select("id,name,amount,due_date,status"),
        supabaseClient.from("purchases").select("id,name,amount,purchase_date")
      ]);
      if (expenseResult.error) throw expenseResult.error;
      if (purchaseResult.error) throw purchaseResult.error;
      data = {
        expenses: expenseResult.data.map(expenseFromCloud),
        purchases: purchaseResult.data.map(purchaseFromCloud)
      };
      saveData();
      render();
      setCloudStatus("Sincronizado com a nuvem", true);
    } catch (error) {
      console.error("Não foi possível atualizar os dados da nuvem.", error);
      showToast("Não foi possível atualizar. Confira sua conexão com a internet.");
    }
  }

  async function saveCloudChange(previousData, table, item, deleting) {
    if (!saveData()) {
      data = previousData;
      render();
      return false;
    }
    if (!cloudUser) return true;
    cloudWriteInProgress = true;
    try {
      if (deleting) {
        const { error } = await supabaseClient.from(table).delete().eq("id", item.id);
        if (error) throw error;
      } else {
        await upsertCloudRows(table, [item], cloudUser.id);
      }
      return true;
    } catch (error) {
      console.error(`Não foi possível sincronizar ${table}.`, error);
      data = previousData;
      saveData();
      render();
      showToast("Não sincronizou. A alteração foi desfeita; confira sua conexão e tente novamente.");
      return false;
    } finally {
      cloudWriteInProgress = false;
    }
  }

  async function signIn() {
    if (!supabaseClient) return openAuthDialog();
    const email = $("#authEmail").value.trim();
    const password = $("#authPassword").value;
    if (!email || !password) {
      setAuthMessage("Informe seu e-mail e sua senha.", "error");
      return;
    }
    $("#signInButton").disabled = true;
    setAuthMessage("Conectando...", "");
    try {
      const { data: result, error } = await supabaseClient.auth.signInWithPassword({ email, password });
      if (error) throw error;
      const connected = await activateCloud(result.user);
      if (connected) {
        $("#authPassword").value = "";
        $("#authDialog").close();
        showToast("Conta conectada e dados sincronizados.");
      }
    } catch (error) {
      console.error("Falha ao entrar ou carregar os dados da nuvem.", error);
      setAuthMessage(error.message || "Não foi possível conectar.", "error");
    } finally {
      $("#signInButton").disabled = false;
    }
  }

  async function signUp() {
    if (!supabaseClient) return openAuthDialog();
    const email = $("#authEmail").value.trim();
    const password = $("#authPassword").value;
    if (!email || !password) {
      setAuthMessage("Informe seu e-mail e escolha uma senha.", "error");
      return;
    }
    if (password.length < 8) {
      setAuthMessage("A senha deve ter pelo menos 8 caracteres.", "error");
      return;
    }
    $("#signUpButton").disabled = true;
    setAuthMessage("Criando sua conta...", "");
    try {
      const { data: result, error } = await supabaseClient.auth.signUp({ email, password });
      if (error) throw error;
      if (result.session) {
        const connected = await activateCloud(result.user);
        if (connected) {
          $("#authPassword").value = "";
          $("#authDialog").close();
          showToast("Conta criada e dados sincronizados.");
        }
      } else {
        setAuthMessage("Conta criada. Confirme o e-mail enviado e depois entre aqui.", "success");
      }
    } catch (error) {
      console.error("Não foi possível criar a conta.", error);
      setAuthMessage(error.message || "Não foi possível criar a conta.", "error");
    } finally {
      $("#signUpButton").disabled = false;
    }
  }

  async function signOut() {
    if (!supabaseClient) return;
    $("#signOutButton").disabled = true;
    try {
      const { error } = await supabaseClient.auth.signOut();
      if (error) throw error;
      cloudUser = null;
      data = { expenses: [], purchases: [] };
      saveData();
      render();
      setCloudStatus("Dados salvos neste dispositivo", false);
      $("#authDialog").close();
      showToast("Você saiu da conta.");
    } catch (error) {
      console.error("Não foi possível sair da conta.", error);
      setAuthMessage(error.message || "Não foi possível sair da conta.", "error");
    } finally {
      $("#signOutButton").disabled = false;
    }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function money(value) {
    return Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  }

  function dateLabel(dateString) {
    if (!dateString) return "—";
    const [year, month, day] = dateString.split("-").map(Number);
    return new Date(year, month - 1, day).toLocaleDateString("pt-BR");
  }

  function iconFor(name) {
    const index = DEFAULT_EXPENSES.findIndex((expense) => expense.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"));
    return index >= 0 ? ICONS[index] : "R$";
  }

  function monthExpenses() {
    return data.expenses.filter((item) => item.month === activeMonth);
  }

  function monthPurchases() {
    return data.purchases.filter((item) => item.month === activeMonth);
  }

  function render() {
    const expenses = monthExpenses();
    const purchases = monthPurchases();
    const expenseTotal = expenses.reduce((sum, item) => sum + Number(item.amount), 0);
    const paid = expenses.filter((item) => item.status === "paid");
    const paidTotal = paid.reduce((sum, item) => sum + Number(item.amount), 0);
    const purchaseTotal = purchases.reduce((sum, item) => sum + Number(item.amount), 0);

    $("#totalExpenses").textContent = money(expenseTotal);
    $("#expenseCount").textContent = `${expenses.length} ${expenses.length === 1 ? "conta cadastrada" : "contas cadastradas"}`;
    $("#paidExpenses").textContent = money(paidTotal);
    $("#paidCount").textContent = `${paid.length} ${paid.length === 1 ? "paga" : "pagas"}`;
    $("#openExpenses").textContent = money(expenseTotal - paidTotal);
    $("#openCount").textContent = `${expenses.length - paid.length} pendentes`;
    $("#totalPurchases").textContent = money(purchaseTotal);
    $("#purchaseCount").textContent = `${purchases.length} ${purchases.length === 1 ? "compra registrada" : "compras registradas"}`;
    $("#purchasePanelTotal").textContent = money(purchaseTotal);
    $("#tableSummary").textContent = `Mostrando ${expenses.length} ${expenses.length === 1 ? "conta" : "contas"}`;

    const expenseRows = $("#expenseRows");
    expenseRows.innerHTML = expenses
      .slice()
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .map((item) => `<tr>
        <td><span class="expense-name-cell"><span class="expense-symbol" aria-hidden="true">${escapeHtml(iconFor(item.name))}</span>${escapeHtml(item.name)}</span></td>
        <td>${dateLabel(item.dueDate)}</td>
        <td class="amount">${money(item.amount)}</td>
        <td><span class="status-pill ${item.status === "paid" ? "paid" : "pending"}">${item.status === "paid" ? "✓ Pago" : "◷ Pendente"}</span></td>
        <td><span class="row-actions">
          <button class="mini-action" type="button" data-action="toggle-expense" data-id="${escapeHtml(item.id)}" aria-label="${item.status === "paid" ? "Marcar como pendente" : "Marcar como pago"}">${item.status === "paid" ? "Reabrir" : "Pagar"}</button>
          <button class="mini-action" type="button" data-action="edit-expense" data-id="${escapeHtml(item.id)}" aria-label="Editar ${escapeHtml(item.name)}">Editar</button>
          <button class="mini-action delete" type="button" data-action="delete-expense" data-id="${escapeHtml(item.id)}" aria-label="Excluir ${escapeHtml(item.name)}">×</button>
        </span></td>
      </tr>`).join("");
    $("#expenseEmpty").hidden = expenses.length > 0;

    $("#purchaseRows").innerHTML = purchases
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((item) => `<div class="purchase-row">
        <span class="purchase-symbol" aria-hidden="true">🛍</span>
        <span class="purchase-info"><strong>${escapeHtml(item.name)}</strong><small>${dateLabel(item.date)}</small></span>
        <span class="purchase-amount">${money(item.amount)}</span>
        <button class="mini-action" type="button" data-action="edit-purchase" data-id="${escapeHtml(item.id)}" aria-label="Editar ${escapeHtml(item.name)}">Editar</button>
        <button class="mini-action delete" type="button" data-action="delete-purchase" data-id="${escapeHtml(item.id)}" aria-label="Excluir ${escapeHtml(item.name)}">×</button>
      </div>`).join("");
    $("#purchaseEmpty").hidden = purchases.length > 0;
    drawChart();
  }

  function drawChart() {
    const [year, month] = activeMonth.split("-").map(Number);
    const months = Array.from({ length: 6 }, (_, index) => {
      const date = new Date(year, month - 6 + index, 1);
      const key = monthKey(date);
      const total = data.purchases
        .filter((purchase) => purchase.month === key)
        .reduce((sum, purchase) => sum + Number(purchase.amount), 0);
      return { key, total, label: date.toLocaleDateString("pt-BR", { month: "short" }).replace(".", "") };
    });
    const max = Math.max(...months.map((item) => item.total), 1);
    $("#purchaseChart").innerHTML = months.map((item) => {
      const height = item.total ? Math.max(10, (item.total / max) * 112) : 3;
      return `<div class="chart-column" title="${escapeHtml(item.label)}: ${money(item.total)}">
        <span class="bar-value">${item.total ? money(item.total) : ""}</span>
        <span class="bar ${item.key === activeMonth ? "current" : ""}" style="height:${height}px"></span>
        <span class="bar-label">${escapeHtml(item.label)}</span>
      </div>`;
    }).join("");
    $("#purchaseChart").setAttribute("aria-label", `Total de compras nos últimos seis meses, até ${months[5].label}`);
  }

  function showToast(message) {
    const toast = $("#toast");
    toast.textContent = message;
    toast.classList.add("visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 2800);
  }

  function openExpense(item) {
    expenseForm.reset();
    $("#expenseId").value = item ? item.id : "";
    $("#expenseDialogTitle").textContent = item ? "Editar conta" : "Adicionar conta";
    $("#expenseName").value = item ? item.name : "";
    $("#expenseAmount").value = item ? item.amount : "";
    $("#expenseDue").value = item ? item.dueDate : `${activeMonth}-01`;
    $("#expenseStatus").value = item ? item.status : "pending";
    expenseDialog.showModal();
  }

  function openPurchase(item) {
    purchaseForm.reset();
    $("#purchaseId").value = item ? item.id : "";
    $("#purchaseDialogTitle").textContent = item ? "Editar compra" : "Registrar compra";
    $("#purchaseName").value = item ? item.name : "";
    $("#purchaseAmount").value = item ? item.amount : "";
    $("#purchaseDate").value = item ? item.date : `${activeMonth}-${String(today.getDate()).padStart(2, "0")}`;
    purchaseDialog.showModal();
  }

  async function addDefaultExpenses() {
    const existing = new Set(monthExpenses().map((item) => item.name.toLocaleLowerCase("pt-BR")));
    const [year, month] = activeMonth.split("-").map(Number);
    const lastDay = new Date(year, month, 0).getDate();
    const dueDay = Math.min(today.getDate(), lastDay);
    const dueDate = `${activeMonth}-${String(dueDay).padStart(2, "0")}`;
    const additions = DEFAULT_EXPENSES
      .filter((name) => !existing.has(name.toLocaleLowerCase("pt-BR")))
      .map((name) => ({
        id: crypto.randomUUID(), name, amount: 0, dueDate, status: "pending", month: activeMonth
      }));
    if (!additions.length) {
      showToast("Sua lista de despesas habituais já está neste mês.");
      return;
    }
    const previousData = copyData();
    data.expenses.push(...additions);
    if (await saveCloudChange(previousData, "expenses", additions, false)) {
      render();
      showToast(`${additions.length} despesas habituais adicionadas. Edite para informar os valores.`);
    }
  }

  function exportCsv() {
    const rows = [["Tipo", "Descrição", "Data", "Valor (R$)", "Status"]];
    monthExpenses().forEach((item) => rows.push(["Conta", item.name, item.dueDate, Number(item.amount).toFixed(2), item.status === "paid" ? "Pago" : "Pendente"]));
    monthPurchases().forEach((item) => rows.push(["Compra", item.name, item.date, Number(item.amount).toFixed(2), "Registrada"]));
    const csv = "\uFEFF" + rows.map((row) => row.map((field) => `"${String(field).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `meu-controle-${activeMonth}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    showToast("Arquivo CSV exportado.");
  }

  monthPicker.value = activeMonth;
  monthPicker.addEventListener("change", () => {
    if (!monthPicker.value) return;
    activeMonth = monthPicker.value;
    render();
  });
  $("#addExpenseTop").addEventListener("click", () => openExpense());
  $("#addExpenseButton").addEventListener("click", () => openExpense());
  $("#addPurchaseButton").addEventListener("click", () => openPurchase());
  $("#addFirstPurchase").addEventListener("click", () => openPurchase());
  $("#addDefaults").addEventListener("click", addDefaultExpenses);
  $("#exportButton").addEventListener("click", exportCsv);
  $("#accountButton").addEventListener("click", openAuthDialog);
  $("#signInButton").addEventListener("click", signIn);
  $("#signUpButton").addEventListener("click", signUp);
  $("#signOutButton").addEventListener("click", signOut);

  expenseForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!expenseForm.reportValidity()) return;
    const id = $("#expenseId").value;
    const dueDate = $("#expenseDue").value;
    const previousData = copyData();
    const item = {
      id: id || crypto.randomUUID(),
      name: $("#expenseName").value.trim(),
      amount: Number($("#expenseAmount").value),
      dueDate,
      status: $("#expenseStatus").value,
      month: dueDate.slice(0, 7)
    };
    if (id) data.expenses = data.expenses.filter((expense) => expense.id !== id);
    data.expenses.push(item);
    if (await saveCloudChange(previousData, "expenses", item, false)) {
      expenseDialog.close();
      activeMonth = item.month;
      monthPicker.value = activeMonth;
      render();
      showToast(id ? "Conta atualizada." : "Conta adicionada.");
    }
  });

  purchaseForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!purchaseForm.reportValidity()) return;
    const id = $("#purchaseId").value;
    const date = $("#purchaseDate").value;
    const previousData = copyData();
    const item = {
      id: id || crypto.randomUUID(),
      name: $("#purchaseName").value.trim(),
      amount: Number($("#purchaseAmount").value),
      date,
      month: date.slice(0, 7)
    };
    if (id) data.purchases = data.purchases.filter((purchase) => purchase.id !== id);
    data.purchases.push(item);
    if (await saveCloudChange(previousData, "purchases", item, false)) {
      purchaseDialog.close();
      activeMonth = item.month;
      monthPicker.value = activeMonth;
      render();
      showToast(id ? "Compra atualizada." : "Compra registrada.");
    }
  });

  document.addEventListener("click", (event) => {
    const closeButton = event.target.closest("[data-close]");
    if (closeButton) {
      $(`#${closeButton.dataset.close}`).close();
      return;
    }
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const { action, id } = button.dataset;
    if (action === "toggle-expense") {
      const item = data.expenses.find((expense) => expense.id === id);
      if (!item) return;
      const previousData = copyData();
      item.status = item.status === "paid" ? "pending" : "paid";
      void saveCloudChange(previousData, "expenses", item, false).then((saved) => {
        if (saved) render();
      });
    } else if (action === "edit-expense") {
      const item = data.expenses.find((expense) => expense.id === id);
      if (item) openExpense(item);
    } else if (action === "delete-expense") {
      if (!window.confirm("Deseja excluir esta conta?")) return;
      const item = data.expenses.find((expense) => expense.id === id);
      if (!item) return;
      const previousData = copyData();
      data.expenses = data.expenses.filter((expense) => expense.id !== id);
      void saveCloudChange(previousData, "expenses", item, true).then((saved) => {
        if (saved) render();
      });
    } else if (action === "edit-purchase") {
      const item = data.purchases.find((purchase) => purchase.id === id);
      if (item) openPurchase(item);
    } else if (action === "delete-purchase") {
      if (!window.confirm("Deseja excluir esta compra?")) return;
      const item = data.purchases.find((purchase) => purchase.id === id);
      if (!item) return;
      const previousData = copyData();
      data.purchases = data.purchases.filter((purchase) => purchase.id !== id);
      void saveCloudChange(previousData, "purchases", item, true).then((saved) => {
        if (saved) render();
      });
    }
  });

  document.querySelectorAll(".modal").forEach((dialog) => {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshCloudData();
  });
  window.addEventListener("focus", () => void refreshCloudData());

  render();
  createCloudClient();
})();
