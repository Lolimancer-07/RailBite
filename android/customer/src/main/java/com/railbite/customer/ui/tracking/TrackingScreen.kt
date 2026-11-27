package com.railbite.customer.ui.tracking

import android.content.Intent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.BluetoothConnected
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.QrCode2
import androidx.compose.material.icons.filled.ReportProblem
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.railbite.core.mesh.TransportMode
import com.railbite.core.model.ChatPresets
import com.railbite.core.model.OrderMessage
import com.railbite.core.ui.LoadingSkeleton
import com.railbite.core.util.BillReceiptBuilder
import com.railbite.core.util.Money
import com.railbite.core.util.Statuses
import com.railbite.core.util.Upi
import com.railbite.customer.ui.components.CashConfirmInlineCard
import com.railbite.customer.ui.components.CashConfirmSheet
import com.railbite.customer.ui.components.FoodAssets
import com.railbite.customer.ui.components.HandoverPinCard
import com.railbite.customer.ui.components.LocalBleActionRequester
import com.railbite.customer.ui.components.OrderProgressTimeline
import com.railbite.customer.ui.components.StatusDot
import com.railbite.customer.ui.components.TransportIndicatorPill
import com.railbite.customer.ui.theme.RailBiteBottomSheetShape
import com.railbite.customer.ui.theme.RailBiteCardBorder
import com.railbite.customer.ui.theme.RailBiteMetrics
import com.railbite.customer.ui.theme.RailBiteNumericType
import com.railbite.customer.ui.theme.RailBitePalette
import com.railbite.customer.ui.theme.RailBiteRadii
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TrackingScreen(
    graph: com.railbite.customer.CustomerGraph,
    orderId: String,
    onBack: () -> Unit,
    onReport: () -> Unit,
) {
    val vm = viewModel(key = "tracking-$orderId") { TrackingViewModel(graph.container, orderId) }
    val state by vm.state.collectAsState()
    val mqttStatuses by vm.mqttStatuses(orderId).collectAsState()
    val transportStatus by graph.container.transportRouter.status.collectAsState()
    val requestBle = LocalBleActionRequester.current

    LaunchedEffect(mqttStatuses) {
        vm.refreshMerged(mqttStatuses)
    }

    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var downloadingBill by remember { mutableStateOf(false) }
    LaunchedEffect(state.error) {
        state.error?.let {
            snackbar.showSnackbar(it)
            vm.clearError()
        }
    }

    LaunchedEffect(state.chatBanner?.id) {
        val banner = state.chatBanner ?: return@LaunchedEffect
        val res = snackbar.showSnackbar(
            message = "Picker: ${banner.body}",
            actionLabel = "Reply",
            withDismissAction = true,
        )
        vm.clearChatBanner()
        if (res == SnackbarResult.ActionPerformed) {
            vm.openChat()
        }
    }

    // Both transports unavailable or the send failed: transient toast surface.
    LaunchedEffect(state.chatError) {
        state.chatError?.let { error ->
            snackbar.showSnackbar(error)
        }
    }

    var showCashSheet by remember { mutableStateOf(false) }
    LaunchedEffect(state.delivered, state.cashConfirmed) {
        if (state.delivered && !state.cashConfirmed) {
            showCashSheet = true
        }
    }

    Scaffold(
        containerColor = RailBitePalette.Canvas,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            Column(Modifier.background(RailBitePalette.SurfaceCard)) {
                TopAppBar(
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = RailBitePalette.SurfaceCard,
                        titleContentColor = RailBitePalette.TextPrimary,
                    ),
                    title = {
                        Text(
                            text = "Live Order Tracking",
                            style = MaterialTheme.typography.titleLarge,
                        )
                    },
                    navigationIcon = {
                        IconButton(onClick = onBack) {
                            Icon(
                                Icons.AutoMirrored.Filled.ArrowBack,
                                contentDescription = "Back",
                                tint = RailBitePalette.TextPrimary,
                            )
                        }
                    },
                    actions = {
                        Surface(
                            shape = RoundedCornerShape(RailBiteRadii.Pill),
                            color = RailBitePalette.CyanTint,
                            border = BorderStroke(1.dp, RailBitePalette.CyanBorder),
                            modifier = Modifier.padding(end = 12.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                            ) {
                                StatusDot(online = !state.failed && !state.relayed)
                                Text(
                                    text = "#${orderId.take(8).uppercase()}",
                                    style = RailBiteNumericType.MetaMono,
                                    color = RailBitePalette.CyanPressed,
                                )
                            }
                        }
                    },
                )
                HorizontalDivider(thickness = 1.dp, color = RailBitePalette.BorderSubtle)
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = RailBiteMetrics.ScreenPadding, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (state.loading) {
                LoadingSkeleton(rows = 4)
            } else {
                val order = state.order
                val code = order?.deliveryCode

                TransportIndicatorPill(
                    status = transportStatus,
                    onClick = if (transportStatus.mode == TransportMode.BLE_DISABLED) requestBle else null,
                )

                if (state.relayed) {
                    RelayBanner(
                        status = state.status,
                        bleDisabled = transportStatus.mode == TransportMode.BLE_DISABLED,
                        retrying = state.retryingBroadcast,
                        onEnableBle = requestBle,
                        onRetry = vm::retryBroadcast,
                        onCancel = { vm.cancelOfflineSearch(onBack) },
                    )
                }

                // Stitch `5ea7ade2` 5-step Meal Journey Timeline
                OrderProgressTimeline(
                    status = state.status,
                    etaMin = state.etaMin,
                    trainNumber = order?.trainNumber ?: state.trainNumber,
                    coach = order?.coach ?: state.relayCoach,
                    berth = order?.berth ?: state.relayBerth,
                    relayed = state.relayed,
                    statusCode = state.statusCode,
                    statusMessage = state.statusMessage,
                )

                // Berth Delivery PIN (`HandoverPinCard`)
                if (state.relayed && state.relayCode != null) {
                    HandoverPinCard(
                        code = state.relayCode!!,
                        subtitle = if (state.relayBerth != null) {
                            "Show this handover PIN to your pantry runner at Berth ${state.relayBerth}."
                        } else {
                            relayHint
                        },
                    )
                } else if (
                    code != null &&
                    (state.status == Statuses.PACKING || state.status == Statuses.OUT_FOR_DELIVERY)
                ) {
                    HandoverPinCard(
                        code = code,
                        subtitle = if (state.status == Statuses.PACKING) {
                            "Order is packing — share this handover PIN when the runner reaches Berth ${order.berth}."
                        } else {
                            "Share this handover PIN with your delivery runner at Berth ${order.berth}."
                        },
                    )
                }

                // Assigned Runner card
                state.captainName?.let { name ->
                    RunnerInfoCard(name = pickerDisplayName(name))
                }

                // Order-scoped Quick Message button (shown once ACCEPTED)
                if (state.chatAvailable) {
                    MessagePickerButton(
                        unreadCount = state.unreadCount,
                        latestMessage = state.messages.lastOrNull(),
                        canSend = state.canSendChat,
                        onClick = vm::openChat,
                    )
                }

                // UPI_QUEUED fallback card
                if (order?.paymentMode == "UPI_QUEUED" && state.status != Statuses.DELIVERED && !state.failed) {
                    UpiPayCard(
                        orderId = orderId,
                        totalPaise = order.totalPaise,
                        onNoUpiApp = {
                            scope.launch {
                                snackbar.showSnackbar("No UPI app found — pay via any UPI app to ${Upi.VPA}")
                            }
                        },
                    )
                }

                // Cash Handover Verification Inline Card (companion to CashConfirmSheet)
                if (state.delivered) {
                    CashConfirmInlineCard(
                        totalPaise = order?.totalPaise ?: state.relayTotalPaise,
                        isUpi = order?.paymentMode == "UPI_QUEUED",
                        confirmed = state.cashConfirmed,
                        confirming = state.cashConfirming,
                        captainName = state.captainName,
                        onConfirmPaid = vm::confirmCash,
                        onReportIssue = onReport,
                    )
                }

                if (state.status == Statuses.DELIVERED) {
                    val billOrder = state.order ?: buildRelayBillOrder(orderId, state)
                    val receipt = BillReceiptBuilder.fromOrder(
                        order = billOrder,
                        fallbackTrainNumber = state.trainNumber.orEmpty(),
                    )
                    ThermalBillCard(
                        receipt = receipt,
                        downloading = downloadingBill,
                        onDownloadPdf = {
                            if (downloadingBill) return@ThermalBillCard
                            downloadingBill = true
                            scope.launch {
                                val result = BillPdfExporter.saveReceiptPdf(context, receipt)
                                downloadingBill = false
                                result.fold(
                                    onSuccess = { exported ->
                                        val action = snackbar.showSnackbar(
                                            message = "Saved ${exported.fileName} to Downloads",
                                            actionLabel = "Open",
                                            withDismissAction = true,
                                        )
                                        if (action == SnackbarResult.ActionPerformed) {
                                            val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                                                setDataAndType(exported.uri, "application/pdf")
                                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                            }
                                            runCatching { context.startActivity(viewIntent) }
                                                .onFailure {
                                                    snackbar.showSnackbar("Saved in Downloads folder (no PDF app installed)")
                                                }
                                        }
                                    },
                                    onFailure = { err ->
                                        snackbar.showSnackbar("Could not download bill: ${err.message ?: "storage error"}")
                                    },
                                )
                            }
                        },
                    )
                } else if (state.relayed) {
                    RelayItemsCard(state.relayItems, state.relayTotalPaise)
                } else {
                    ItemsCard(state.order)
                }

                if ((state.status == Statuses.PLACED || state.status == Statuses.ASSIGNED) && !state.relayed) {
                    OutlinedButton(
                        onClick = vm::cancelOrder,
                        shape = RoundedCornerShape(RailBiteRadii.Button),
                        border = BorderStroke(1.dp, RailBitePalette.BorderSubtle),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = RailBitePalette.TextPrimary),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = RailBiteMetrics.TouchTargetMin),
                    ) {
                        Text("Cancel Order", style = MaterialTheme.typography.labelLarge)
                    }
                }

                // Stitch `5ea7ade2` bottom Report Issue card
                Surface(
                    onClick = onReport,
                    shape = RoundedCornerShape(RailBiteRadii.Card),
                    color = RailBitePalette.SurfaceCard,
                    border = RailBiteCardBorder,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = RailBiteMetrics.TouchTargetMin),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.ReportProblem,
                            contentDescription = null,
                            tint = RailBitePalette.SemanticRed,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(
                            text = "Train diverted or berth changed?",
                            style = MaterialTheme.typography.bodySmall,
                            color = RailBitePalette.TextSecondary,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = "Report Issue",
                            style = MaterialTheme.typography.labelLarge,
                            color = RailBitePalette.CyanPrimary,
                        )
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                            contentDescription = null,
                            tint = RailBitePalette.CyanPrimary,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }

                Spacer(Modifier.height(10.dp))
            }
        }
    }

    if (state.chatOpen) {
        OrderChatBottomSheet(
            pickerName = state.captainName?.let(::pickerDisplayName) ?: "Pantry Picker",
            messages = state.messages,
            canSend = state.canSendChat,
            offlinePresetsOnly = state.relayed || !transportStatus.lanReachable,
            sending = state.sendingMessage,
            error = state.chatError,
            pendingIds = state.pendingMessageIds,
            onSendPreset = { preset -> vm.sendChatMessage(preset.body, preset.code) },
            onSendCustom = { text -> vm.sendChatMessage(text, null) },
            onDismissError = vm::clearChatError,
            onDismiss = vm::closeChat,
        )
    }

    if (showCashSheet && state.delivered && !state.cashConfirmed) {
        CashConfirmSheet(
            totalPaise = state.order?.totalPaise ?: state.relayTotalPaise,
            isUpi = state.order?.paymentMode == "UPI_QUEUED",
            captainName = state.captainName,
            confirming = state.cashConfirming,
            onConfirmPaid = {
                showCashSheet = false
                vm.confirmCash()
            },
            onReportMismatch = onReport,
            onDismiss = { showCashSheet = false },
        )
    }
}

private val relayHint = "Show this code to the pantry runner when the food reaches your seat."

@Composable
private fun RelayBanner(
    status: String,
    bleDisabled: Boolean,
    retrying: Boolean,
    onEnableBle: () -> Unit,
    onRetry: () -> Unit,
    onCancel: () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(RailBiteRadii.Card),
        color = RailBitePalette.CyanTint,
        border = BorderStroke(1.dp, RailBitePalette.CyanBorder),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(
                    imageVector = Icons.Filled.BluetoothConnected,
                    contentDescription = null,
                    tint = RailBitePalette.CyanPrimary,
                    modifier = Modifier.size(20.dp),
                )
                Text(
                    text = if (status == Statuses.BROADCASTING) {
                        "Broadcasting 23B order over BLE mesh (hopping phone-to-phone to nearest picker). Works in Airplane Mode with Bluetooth ON."
                    } else {
                        "Connected over offline BLE mesh. Live status and 1-tap quick messages work without internet."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = RailBitePalette.CyanPressed,
                )
            }
            if (bleDisabled) {
                Button(
                    onClick = onEnableBle,
                    shape = RoundedCornerShape(RailBiteRadii.Button),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = RailBitePalette.SemanticAmber,
                        contentColor = Color.White,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("Enable Bluetooth to Broadcast", style = MaterialTheme.typography.labelLarge)
                }
            } else if (status == Statuses.BROADCASTING) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    OutlinedButton(
                        onClick = onRetry,
                        enabled = !retrying,
                        shape = RoundedCornerShape(RailBiteRadii.Button),
                        border = BorderStroke(1.dp, RailBitePalette.CyanBorder),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(
                            text = if (retrying) "Broadcasting…" else "Retry Broadcast",
                            style = MaterialTheme.typography.labelMedium,
                            color = RailBitePalette.CyanPressed,
                        )
                    }
                    OutlinedButton(
                        onClick = onCancel,
                        shape = RoundedCornerShape(RailBiteRadii.Button),
                        border = BorderStroke(1.dp, RailBitePalette.BorderSubtle),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(
                            text = "Cancel Search",
                            style = MaterialTheme.typography.labelMedium,
                            color = RailBitePalette.TextSecondary,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun RunnerInfoCard(name: String) {
    Card(
        shape = RoundedCornerShape(RailBiteRadii.Card),
        colors = CardDefaults.cardColors(containerColor = RailBitePalette.SurfaceCard),
        border = RailBiteCardBorder,
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.padding(14.dp),
        ) {
            Surface(
                shape = CircleShape,
                color = RailBitePalette.ImageTile,
                border = RailBiteCardBorder,
                modifier = Modifier.size(44.dp),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.Filled.Person,
                        contentDescription = null,
                        tint = RailBitePalette.TextSecondary,
                        modifier = Modifier.size(22.dp),
                    )
                }
            }
            Column(Modifier.weight(1f)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = name,
                        style = MaterialTheme.typography.titleSmall,
                        color = RailBitePalette.TextPrimary,
                    )
                    Icon(
                        imageVector = Icons.Filled.Verified,
                        contentDescription = null,
                        tint = RailBitePalette.SemanticGreen,
                        modifier = Modifier.size(15.dp),
                    )
                }
                Text(
                    text = "Verified Pantry Runner",
                    style = MaterialTheme.typography.bodySmall,
                    color = RailBitePalette.TextSecondary,
                )
            }
        }
    }
}

@Composable
private fun UpiPayCard(orderId: String, totalPaise: Int, onNoUpiApp: () -> Unit) {
    val context = LocalContext.current
    Card(
        shape = RoundedCornerShape(RailBiteRadii.Card),
        colors = CardDefaults.cardColors(containerColor = RailBitePalette.SurfaceCard),
        border = BorderStroke(1.dp, RailBitePalette.CyanBorder),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Filled.QrCode2,
                    contentDescription = null,
                    tint = RailBitePalette.CyanPrimary,
                    modifier = Modifier.size(20.dp),
                )
                Text("Pay via UPI", style = MaterialTheme.typography.titleSmall, color = RailBitePalette.TextPrimary)
            }
            Text(
                text = "Queued for digital payment — pay ${Money.rupees(totalPaise)} using any installed UPI app, then confirm after delivery.",
                style = MaterialTheme.typography.bodySmall,
                color = RailBitePalette.TextSecondary,
            )
            Button(
                onClick = { if (!Upi.launch(context, orderId, totalPaise)) onNoUpiApp() },
                shape = RoundedCornerShape(RailBiteRadii.Button),
                colors = ButtonDefaults.buttonColors(
                    containerColor = RailBitePalette.CyanPrimary,
                    contentColor = Color.White,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(RailBiteMetrics.PrimaryButtonHeight),
            ) {
                Text(
                    text = "Pay ${Money.rupees(totalPaise)} via UPI",
                    style = MaterialTheme.typography.titleSmall,
                )
            }
        }
    }
}

private fun pickerDisplayName(name: String): String =
    name.substringBefore(" (Picker").trim()

@Composable
private fun RelayItemsCard(
    items: List<com.railbite.core.mesh.MeshOrderPayload.Item>,
    totalPaise: Int,
) {
    Card(
        shape = RoundedCornerShape(RailBiteRadii.Card),
        colors = CardDefaults.cardColors(containerColor = RailBitePalette.SurfaceCard),
        border = RailBiteCardBorder,
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text("Order Summary", style = MaterialTheme.typography.titleSmall, color = RailBitePalette.TextPrimary)
            items.forEach { item ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(44.dp)
                            .clip(RoundedCornerShape(RailBiteRadii.Button))
                            .background(RailBitePalette.ImageTile),
                    ) {
                        Image(
                            painter = painterResource(id = FoodAssets.drawableFor(item.name)),
                            contentDescription = item.name,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                    Text(
                        text = "${item.qty}× ${item.name}",
                        style = MaterialTheme.typography.bodyMedium,
                        color = RailBitePalette.TextPrimary,
                        modifier = Modifier.weight(1f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = Money.rupees(item.unitPricePaise * item.qty),
                        style = RailBiteNumericType.PriceMedium,
                        color = RailBitePalette.TextPrimary,
                    )
                }
            }
            HorizontalDivider(thickness = 1.dp, color = RailBitePalette.BorderSubtle)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("Amount Payable (COD)", style = MaterialTheme.typography.titleSmall, color = RailBitePalette.TextPrimary)
                Text(
                    text = Money.rupees(totalPaise),
                    style = RailBiteNumericType.PriceLarge,
                    color = RailBitePalette.CyanPrimary,
                )
            }
        }
    }
}

@Composable
private fun ItemsCard(order: com.railbite.core.model.Order?) {
    Card(
        shape = RoundedCornerShape(RailBiteRadii.Card),
        colors = CardDefaults.cardColors(containerColor = RailBitePalette.SurfaceCard),
        border = RailBiteCardBorder,
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            val items = order?.items.orEmpty()
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("Order Summary", style = MaterialTheme.typography.titleSmall, color = RailBitePalette.TextPrimary)
                if (items.isNotEmpty()) {
                    Text(
                        text = "${items.sumOf { it.qty }} items",
                        style = MaterialTheme.typography.bodySmall,
                        color = RailBitePalette.TextSecondary,
                    )
                }
            }
            items.forEach { item ->
                val itemName = item.name ?: item.itemId.take(8)
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(44.dp)
                            .clip(RoundedCornerShape(RailBiteRadii.Button))
                            .background(RailBitePalette.ImageTile),
                    ) {
                        Image(
                            painter = painterResource(id = FoodAssets.drawableFor(itemName)),
                            contentDescription = itemName,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                    Text(
                        text = "${item.qty}× $itemName",
                        style = MaterialTheme.typography.bodyMedium,
                        color = RailBitePalette.TextPrimary,
                        modifier = Modifier.weight(1f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = Money.rupees(item.unitPricePaise * item.qty),
                        style = RailBiteNumericType.PriceMedium,
                        color = RailBitePalette.TextPrimary,
                    )
                }
            }
            if (items.isEmpty()) {
                Text(
                    text = "Items load when the server is reachable.",
                    style = MaterialTheme.typography.bodySmall,
                    color = RailBitePalette.TextSecondary,
                )
            }
            HorizontalDivider(thickness = 1.dp, color = RailBitePalette.BorderSubtle)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column {
                    Text("Amount Payable", style = MaterialTheme.typography.titleSmall, color = RailBitePalette.TextPrimary)
                    Text(
                        text = if (order?.paymentMode == "UPI_QUEUED") "Digital / UPI Queued" else "Cash on Delivery",
                        style = MaterialTheme.typography.bodySmall,
                        color = RailBitePalette.TextSecondary,
                    )
                }
                Text(
                    text = Money.rupees(order?.totalPaise ?: 0),
                    style = RailBiteNumericType.HeroTotal,
                    color = RailBitePalette.CyanPrimary,
                )
            }
        }
    }
}

private fun buildRelayBillOrder(
    orderId: String,
    state: TrackingUiState,
): com.railbite.core.model.Order {
    val nowIso = state.relayCreatedAt ?: java.time.Instant.now().toString()
    return com.railbite.core.model.Order(
        id = orderId,
        trainNumber = state.trainNumber.orEmpty(),
        pnr = state.relayPnr.orEmpty(),
        coach = state.relayCoach.orEmpty(),
        berth = state.relayBerth ?: 0,
        diners = 1,
        track = "READY",
        status = state.status,
        paymentMode = "COD",
        totalPaise = state.relayTotalPaise,
        source = "RELAY",
        verified = 1,
        createdAt = nowIso,
        updatedAt = nowIso,
        items = state.relayItems.map {
            com.railbite.core.model.OrderItem(
                itemId = it.itemId,
                qty = it.qty,
                unitPricePaise = it.unitPricePaise,
                name = it.name,
            )
        },
    )
}

@Composable
private fun MessagePickerButton(
    unreadCount: Int,
    latestMessage: OrderMessage?,
    canSend: Boolean,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(RailBiteRadii.Card),
        color = RailBitePalette.SurfaceCard,
        border = if (unreadCount > 0) BorderStroke(1.dp, RailBitePalette.CyanPrimary) else RailBiteCardBorder,
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = RailBiteMetrics.TouchTargetMin),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
        ) {
            Surface(
                shape = RoundedCornerShape(RailBiteRadii.Button),
                color = RailBitePalette.CyanTint,
                border = BorderStroke(1.dp, RailBitePalette.CyanBorder),
                modifier = Modifier.size(40.dp),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.Filled.ChatBubbleOutline,
                        contentDescription = null,
                        tint = RailBitePalette.CyanPrimary,
                        modifier = Modifier.size(20.dp),
                    )
                }
            }
            Column(Modifier.weight(1f)) {
                Text(
                    text = "Message Picker",
                    style = MaterialTheme.typography.titleSmall,
                    color = RailBitePalette.TextPrimary,
                )
                val subtitle = when {
                    latestMessage != null -> {
                        val prefix = if (latestMessage.senderRole == "CUSTOMER") "You: " else "Picker: "
                        prefix + latestMessage.body
                    }
                    canSend -> "Quick updates like \"Where are you?\" or \"I'm at my seat\""
                    else -> "Order complete — view chat history"
                }
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (unreadCount > 0) RailBitePalette.CyanPressed else RailBitePalette.TextSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (unreadCount > 0) {
                Surface(
                    shape = RoundedCornerShape(RailBiteRadii.Pill),
                    color = RailBitePalette.CyanPrimary,
                ) {
                    Text(
                        text = "$unreadCount",
                        style = MaterialTheme.typography.labelMedium,
                        color = Color.White,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                    )
                }
            } else {
                Icon(
                    imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                    contentDescription = null,
                    tint = RailBitePalette.TextMuted,
                    modifier = Modifier.size(20.dp),
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun OrderChatBottomSheet(
    pickerName: String,
    messages: List<OrderMessage>,
    canSend: Boolean,
    offlinePresetsOnly: Boolean,
    sending: Boolean,
    error: String?,
    pendingIds: Set<String> = emptySet(),
    onSendPreset: (com.railbite.core.model.ChatPreset) -> Unit,
    onSendCustom: (String) -> Unit,
    onDismissError: () -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var draft by remember { mutableStateOf("") }
    val listState = rememberLazyListState()

    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) {
            listState.animateScrollToItem(messages.lastIndex)
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        shape = RailBiteBottomSheetShape,
        containerColor = RailBitePalette.SurfaceCard,
        scrimColor = RailBitePalette.DarkSlate.copy(alpha = 0.45f),
        dragHandle = {
            Box(
                modifier = Modifier
                    .padding(vertical = 10.dp)
                    .size(width = 40.dp, height = 4.dp)
                    .clip(RoundedCornerShape(RailBiteRadii.Pill))
                    .background(RailBitePalette.BorderSubtle),
            )
        },
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .imePadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        text = pickerName,
                        style = MaterialTheme.typography.titleMedium,
                        color = RailBitePalette.TextPrimary,
                    )
                    Text(
                        text = if (canSend) "Live quick messages for your order" else "Order completed — chat closed (read-only)",
                        style = MaterialTheme.typography.bodySmall,
                        color = RailBitePalette.TextSecondary,
                    )
                }
                IconButton(onClick = onDismiss) {
                    Icon(
                        imageVector = Icons.Filled.Close,
                        contentDescription = "Close chat",
                        tint = RailBitePalette.TextSecondary,
                    )
                }
            }

            HorizontalDivider(thickness = 1.dp, color = RailBitePalette.BorderSubtle)

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 140.dp, max = 260.dp),
            ) {
                if (messages.isEmpty()) {
                    Text(
                        text = "No messages yet. Tap a quick note below to reach your runner.",
                        style = MaterialTheme.typography.bodySmall,
                        color = RailBitePalette.TextMuted,
                        modifier = Modifier
                            .align(Alignment.Center)
                            .padding(horizontal = 12.dp),
                    )
                } else {
                    LazyColumn(
                        state = listState,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        items(messages, key = { it.id }) { msg ->
                            CustomerChatBubble(msg, pending = msg.id in pendingIds)
                        }
                    }
                }
            }

            if (error != null) {
                Surface(
                    onClick = onDismissError,
                    shape = RoundedCornerShape(RailBiteRadii.Button),
                    color = RailBitePalette.SemanticRedTint,
                    border = BorderStroke(1.dp, RailBitePalette.SemanticRedBorder),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = error,
                        style = MaterialTheme.typography.bodySmall,
                        color = RailBitePalette.SemanticRed,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    )
                }
            }

            if (canSend) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    ChatPresets.CUSTOMER.chunked(2).forEach { rowPresets ->
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            rowPresets.forEach { preset ->
                                Surface(
                                    onClick = { if (!sending) onSendPreset(preset) },
                                    shape = RoundedCornerShape(RailBiteRadii.Pill),
                                    color = RailBitePalette.CyanTint,
                                    border = BorderStroke(1.dp, RailBitePalette.CyanBorder),
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 44.dp),
                                ) {
                                    Box(
                                        contentAlignment = Alignment.Center,
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                    ) {
                                        Text(
                                            text = preset.body,
                                            style = MaterialTheme.typography.labelMedium,
                                            color = RailBitePalette.CyanPressed,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                if (offlinePresetsOnly) {
                    Surface(
                        shape = RoundedCornerShape(RailBiteRadii.Button),
                        color = RailBitePalette.Canvas,
                        border = RailBiteCardBorder,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = "Offline BLE Mesh active — tap any 1-tap preset above to message your picker.",
                            style = MaterialTheme.typography.bodySmall,
                            color = RailBitePalette.TextSecondary,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                        )
                    }
                } else {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        OutlinedTextField(
                            value = draft,
                            onValueChange = { input ->
                                if (input.length <= ChatPresets.MAX_BODY_LENGTH) {
                                    draft = input
                                }
                            },
                            placeholder = { Text("Type a short note (max 120)…") },
                            singleLine = true,
                            shape = RoundedCornerShape(RailBiteRadii.Button),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = RailBitePalette.CyanPrimary,
                                unfocusedBorderColor = RailBitePalette.BorderSubtle,
                            ),
                            modifier = Modifier.weight(1f),
                        )
                        Button(
                            onClick = {
                                val toSend = draft.trim()
                                if (toSend.isNotEmpty() && !sending) {
                                    onSendCustom(toSend)
                                    draft = ""
                                }
                            },
                            enabled = draft.isNotBlank() && !sending,
                            shape = RoundedCornerShape(RailBiteRadii.Button),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = RailBitePalette.CyanPrimary,
                                contentColor = Color.White,
                            ),
                            modifier = Modifier.heightIn(min = RailBiteMetrics.TouchTargetMin),
                        ) {
                            if (sending) {
                                CircularProgressIndicator(
                                    color = Color.White,
                                    strokeWidth = 2.dp,
                                    modifier = Modifier.size(18.dp),
                                )
                            } else {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Filled.Send,
                                    contentDescription = "Send",
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        }
                    }
                }
            } else {
                Surface(
                    shape = RoundedCornerShape(RailBiteRadii.Button),
                    color = RailBitePalette.Canvas,
                    border = RailBiteCardBorder,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Lock,
                            contentDescription = null,
                            tint = RailBitePalette.TextSecondary,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = "Chat closed",
                            style = MaterialTheme.typography.labelLarge,
                            color = RailBitePalette.TextSecondary,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun CustomerChatBubble(msg: OrderMessage, pending: Boolean) {
    val mine = msg.senderRole == "CUSTOMER"
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start,
    ) {
        Surface(
            shape = RoundedCornerShape(RailBiteRadii.Button),
            color = if (mine) RailBitePalette.DarkSlate else RailBitePalette.Canvas,
            border = if (mine) null else RailBiteCardBorder,
            modifier = Modifier.widthIn(max = 270.dp),
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = msg.body,
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (mine) Color.White else RailBitePalette.TextPrimary,
                )
                Text(
                    text = (if (mine) "You" else "Picker") + " · " +
                        chatTransportLabel(msg, pending) + " · " +
                        formatChatTime(msg.createdAt),
                    style = MaterialTheme.typography.labelSmall,
                    color = if (mine) RailBitePalette.TextMuted else RailBitePalette.TextSecondary,
                )
            }
        }
    }
}

private fun formatChatTime(epochMs: Long): String = runCatching {
    java.time.Instant.ofEpochMilli(epochMs)
        .atZone(java.time.ZoneId.systemDefault())
        .format(java.time.format.DateTimeFormatter.ofPattern("HH:mm"))
}.getOrDefault("")

private fun chatTransportLabel(msg: OrderMessage, pending: Boolean): String = when {
    pending -> "Sending…"
    msg.id.startsWith("ble-") -> "BLE"
    else -> "LAN"
}
