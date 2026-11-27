package com.railbite.customer.ui.tracking

import android.content.ContentValues
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color as AndroidColor
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.util.Log
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Download
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.railbite.core.util.BillReceipt
import com.railbite.core.util.BillReceiptBuilder
import com.railbite.customer.ui.theme.RailBiteCardBorder
import com.railbite.customer.ui.theme.RailBiteMetrics
import com.railbite.customer.ui.theme.RailBitePalette
import com.railbite.customer.ui.theme.RailBiteRadii
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream

private val ReceiptInk = Color(0xFF0F172A)
private val ReceiptMuted = Color(0xFF475569)
private val ReceiptRule = Color(0xFF94A3B8)

private val ReceiptMono = TextStyle(
    fontFamily = FontFamily.Monospace,
    fontSize = 12.sp,
    lineHeight = 16.sp,
    color = ReceiptInk,
)

private val ReceiptMonoBold = ReceiptMono.copy(fontWeight = FontWeight.Bold)

/**
 * Thermal-printer style GST bill preview matching RailBite's receipt template,
 * paired with a reliable Downloads PDF exporter.
 */
@Composable
fun ThermalBillCard(
    receipt: BillReceipt,
    downloading: Boolean,
    onDownloadPdf: () -> Unit,
) {
    Card(
        shape = RoundedCornerShape(RailBiteRadii.Card),
        colors = CardDefaults.cardColors(containerColor = RailBitePalette.SurfaceCard),
        border = RailBiteCardBorder,
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(Color.White)
                .padding(horizontal = 16.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            // Centered thermal receipt header
            Text(
                text = receipt.title,
                style = TextStyle(
                    fontFamily = FontFamily.SansSerif,
                    fontWeight = FontWeight.ExtraBold,
                    fontSize = 17.sp,
                    letterSpacing = 0.6.sp,
                    color = ReceiptInk,
                ),
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )
            Text(
                text = receipt.subtitle,
                style = ReceiptMono.copy(fontSize = 11.sp, color = ReceiptMuted),
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )
            Text(
                text = "BILL NO: ${receipt.billNo}",
                style = ReceiptMonoBold,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )

            ReceiptDashedDivider(Modifier.padding(vertical = 4.dp))

            // Seat / Date and PNR / Time metadata
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = "SEAT: ${receipt.seatLabel}",
                    style = ReceiptMono,
                )
                Text(
                    text = "DATE: ${receipt.dateText}",
                    style = ReceiptMono,
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = "CUST: ${receipt.customerLabel}",
                    style = ReceiptMono,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = "TIME: ${receipt.timeText}",
                    style = ReceiptMono,
                )
            }

            ReceiptDashedDivider(Modifier.padding(vertical = 4.dp))

            // 4-column table header: DESCRIPTION | QTY | RATE | AMOUNT
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("DESCRIPTION", style = ReceiptMonoBold, modifier = Modifier.weight(1f))
                Text(
                    "QTY",
                    style = ReceiptMonoBold,
                    textAlign = TextAlign.End,
                    modifier = Modifier.width(34.dp),
                )
                Text(
                    "RATE",
                    style = ReceiptMonoBold,
                    textAlign = TextAlign.End,
                    modifier = Modifier.width(62.dp),
                )
                Text(
                    "AMOUNT",
                    style = ReceiptMonoBold,
                    textAlign = TextAlign.End,
                    modifier = Modifier.width(68.dp),
                )
            }

            ReceiptDashedDivider(Modifier.padding(vertical = 3.dp))

            // Item rows
            receipt.lines.forEach { line ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.Top,
                ) {
                    Text(
                        text = line.description,
                        style = ReceiptMono,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .weight(1f)
                            .padding(end = 6.dp),
                    )
                    Text(
                        text = line.qty.toString(),
                        style = ReceiptMono,
                        textAlign = TextAlign.End,
                        modifier = Modifier.width(34.dp),
                    )
                    Text(
                        text = BillReceiptBuilder.formatPlain(line.ratePaise),
                        style = ReceiptMono,
                        textAlign = TextAlign.End,
                        modifier = Modifier.width(62.dp),
                    )
                    Text(
                        text = BillReceiptBuilder.formatPlain(line.amountPaise),
                        style = ReceiptMono,
                        textAlign = TextAlign.End,
                        modifier = Modifier.width(68.dp),
                    )
                }
            }

            ReceiptDashedDivider(Modifier.padding(vertical = 4.dp))

            // Subtotal & GST breakdown
            ReceiptAmountRow("SUB TOTAL", BillReceiptBuilder.formatRupee(receipt.subTotalPaise))
            ReceiptAmountRow("CGST @ 2.5%", BillReceiptBuilder.formatRupee(receipt.cgstPaise))
            ReceiptAmountRow("SGST @ 2.5%", BillReceiptBuilder.formatRupee(receipt.sgstPaise))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
            ) {
                Text(
                    text = "( + ) ROUND OFF  ${BillReceiptBuilder.formatPlain(receipt.roundOffPaise)}",
                    style = ReceiptMono.copy(fontSize = 11.sp, color = ReceiptMuted),
                )
            }

            ReceiptDashedDivider(Modifier.padding(vertical = 4.dp))

            // Grand Total row
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "TOTAL",
                    style = TextStyle(
                        fontFamily = FontFamily.SansSerif,
                        fontWeight = FontWeight.ExtraBold,
                        fontSize = 16.sp,
                        color = ReceiptInk,
                    ),
                )
                Text(
                    text = BillReceiptBuilder.formatRupee(receipt.totalPaise),
                    style = TextStyle(
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.ExtraBold,
                        fontSize = 16.sp,
                        color = ReceiptInk,
                    ),
                )
            }

            ReceiptDashedDivider(Modifier.padding(vertical = 4.dp))

            // Inclusive tax summary
            Text(
                text = "ABOVE PRICES INCLUDE TAXES",
                style = ReceiptMonoBold.copy(fontSize = 11.sp),
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )
            ReceiptAmountRow("TOTAL GST", BillReceiptBuilder.formatRupee(receipt.totalGstPaise))
            ReceiptAmountRow("NON-TAXABLE", BillReceiptBuilder.formatRupee(receipt.nonTaxablePaise))

            ReceiptDashedDivider(Modifier.padding(vertical = 4.dp))

            // Paid by + closing footer
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text("PAID BY:", style = ReceiptMonoBold)
                Text(receipt.paidBy, style = ReceiptMonoBold)
            }
            Spacer(Modifier.height(2.dp))
            Text(
                text = receipt.footerNote,
                style = ReceiptMonoBold.copy(fontSize = 11.5.sp),
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )
            Text(
                text = receipt.timeText,
                style = ReceiptMono,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )

            Spacer(Modifier.height(6.dp))

            OutlinedButton(
                onClick = onDownloadPdf,
                enabled = !downloading,
                shape = RoundedCornerShape(RailBiteRadii.Button),
                border = RailBiteCardBorder,
                colors = ButtonDefaults.outlinedButtonColors(
                    containerColor = RailBitePalette.Canvas,
                    contentColor = RailBitePalette.TextPrimary,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = RailBiteMetrics.TouchTargetMin),
            ) {
                if (downloading) {
                    CircularProgressIndicator(
                        color = RailBitePalette.CyanPrimary,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.size(8.dp))
                    Text("Saving PDF...", style = MaterialTheme.typography.labelLarge)
                } else {
                    Icon(
                        imageVector = Icons.Filled.Download,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.size(8.dp))
                    Text("Download PDF Bill", style = MaterialTheme.typography.labelLarge)
                }
            }
        }
    }
}

@Composable
private fun ReceiptAmountRow(label: String, value: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(text = label, style = ReceiptMono)
        Text(text = value, style = ReceiptMono)
    }
}

@Composable
private fun ReceiptDashedDivider(modifier: Modifier = Modifier) {
    Canvas(
        modifier = modifier
            .fillMaxWidth()
            .height(2.dp),
    ) {
        drawLine(
            color = ReceiptRule,
            start = Offset(0f, size.height / 2f),
            end = Offset(size.width, size.height / 2f),
            strokeWidth = 1.2f,
            pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 4f), 0f),
        )
    }
}

data class ExportedBill(
    val uri: Uri,
    val fileName: String,
)

/**
 * Generates a thermal-receipt PDF using top-down coordinates and saves it to Android's
 * Downloads collection (`MediaStore.Downloads`, API 29+) so system file managers & PDF viewers open it cleanly.
 */
object BillPdfExporter {

    private const val TAG = "RailBiteBill"
    private const val PAGE_WIDTH = 360
    private const val MARGIN_X = 20f

    suspend fun saveReceiptPdf(
        context: Context,
        receipt: BillReceipt,
    ): Result<ExportedBill> = withContext(Dispatchers.IO) {
        runCatching {
            val pdfBytes = renderPdfBytes(receipt)
            val uri = writeToDownloadsMediaStore(context, receipt.fileName, pdfBytes)
                ?: throw IllegalStateException("MediaStore Downloads rejected PDF creation")
            ExportedBill(uri = uri, fileName = receipt.fileName)
        }.onFailure { err ->
            Log.e(TAG, "Failed saving bill PDF ${receipt.fileName}: ${err.message}", err)
        }
    }

    private fun writeToDownloadsMediaStore(
        context: Context,
        fileName: String,
        bytes: ByteArray,
    ): Uri? {
        val resolver = context.contentResolver
        val collections = listOf(
            MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
            MediaStore.Files.getContentUri("external"),
        )
        for (collection in collections) {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, fileName)
                put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf")
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = runCatching { resolver.insert(collection, values) }.getOrNull() ?: continue
            val wrote = runCatching {
                resolver.openOutputStream(uri)?.use { stream ->
                    stream.write(bytes)
                    stream.flush()
                } ?: throw IllegalStateException("Null output stream for $uri")
                true
            }.getOrElse { err ->
                Log.w(TAG, "Failed writing stream for $uri: ${err.message}")
                runCatching { resolver.delete(uri, null, null) }
                false
            }
            if (wrote) {
                runCatching {
                    resolver.update(
                        uri,
                        ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) },
                        null,
                        null,
                    )
                }
                return uri
            }
        }
        return null
    }

    private fun renderPdfBytes(receipt: BillReceipt): ByteArray {
        val wrappedItems = receipt.lines.map { line ->
            line to wrapText(line.description, maxChars = 22)
        }
        val extraLinesCount = wrappedItems.sumOf { (_, lines) -> lines.size.coerceAtLeast(1) }
        val pageHeight = (460 + extraLinesCount * 16).coerceAtLeast(520)

        val document = PdfDocument()
        val pageInfo = PdfDocument.PageInfo.Builder(PAGE_WIDTH, pageHeight, 1).create()
        val page = document.startPage(pageInfo)
        val canvas: Canvas = page.canvas
        canvas.drawColor(AndroidColor.WHITE)

        val rightX = PAGE_WIDTH - MARGIN_X
        val centerX = PAGE_WIDTH / 2f
        val qtyX = rightX - 118f
        val rateX = rightX - 60f

        val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = AndroidColor.rgb(15, 23, 42)
            textSize = 16f
            typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
        }
        val subPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = AndroidColor.rgb(71, 85, 105)
            textSize = 9.5f
            typeface = Typeface.MONOSPACE
            textAlign = Paint.Align.CENTER
        }
        val monoLeft = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = AndroidColor.rgb(15, 23, 42)
            textSize = 10f
            typeface = Typeface.MONOSPACE
            textAlign = Paint.Align.LEFT
        }
        val monoRight = Paint(monoLeft).apply {
            textAlign = Paint.Align.RIGHT
        }
        val monoBoldLeft = Paint(monoLeft).apply {
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
        }
        val monoBoldRight = Paint(monoBoldLeft).apply {
            textAlign = Paint.Align.RIGHT
        }
        val monoBoldCenter = Paint(monoBoldLeft).apply {
            textAlign = Paint.Align.CENTER
        }
        val totalLeft = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = AndroidColor.rgb(15, 23, 42)
            textSize = 14f
            typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
            textAlign = Paint.Align.LEFT
        }
        val totalRight = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = AndroidColor.rgb(15, 23, 42)
            textSize = 14f
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
            textAlign = Paint.Align.RIGHT
        }
        val dashPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = AndroidColor.rgb(148, 163, 184)
            strokeWidth = 1f
            style = Paint.Style.STROKE
            pathEffect = DashPathEffect(floatArrayOf(4f, 3f), 0f)
        }

        fun drawDash(yPos: Float): Float {
            canvas.drawLine(MARGIN_X, yPos, rightX, yPos, dashPaint)
            return yPos + 14f
        }

        var y = 34f
        canvas.drawText(receipt.title, centerX, y, titlePaint)
        y += 15f
        canvas.drawText(receipt.subtitle, centerX, y, subPaint)
        y += 15f
        canvas.drawText("BILL NO: ${receipt.billNo}", centerX, y, monoBoldCenter)
        y += 12f
        y = drawDash(y)

        canvas.drawText("SEAT: ${receipt.seatLabel}", MARGIN_X, y, monoLeft)
        canvas.drawText("DATE: ${receipt.dateText}", rightX, y, monoRight)
        y += 15f
        canvas.drawText("CUST: ${receipt.customerLabel.take(22)}", MARGIN_X, y, monoLeft)
        canvas.drawText("TIME: ${receipt.timeText}", rightX, y, monoRight)
        y += 10f
        y = drawDash(y)

        canvas.drawText("DESCRIPTION", MARGIN_X, y, monoBoldLeft)
        canvas.drawText("QTY", qtyX, y, monoBoldRight)
        canvas.drawText("RATE", rateX, y, monoBoldRight)
        canvas.drawText("AMOUNT", rightX, y, monoBoldRight)
        y += 9f
        y = drawDash(y)

        wrappedItems.forEach { (line, descLines) ->
            descLines.forEachIndexed { idx, chunk ->
                canvas.drawText(chunk, MARGIN_X, y, monoLeft)
                if (idx == 0) {
                    canvas.drawText(line.qty.toString(), qtyX, y, monoRight)
                    canvas.drawText(BillReceiptBuilder.formatPlain(line.ratePaise), rateX, y, monoRight)
                    canvas.drawText(BillReceiptBuilder.formatPlain(line.amountPaise), rightX, y, monoRight)
                }
                y += 14f
            }
            y += 2f
        }

        y -= 2f
        y = drawDash(y)

        canvas.drawText("SUB TOTAL", MARGIN_X, y, monoLeft)
        canvas.drawText(BillReceiptBuilder.formatRupee(receipt.subTotalPaise), rightX, y, monoRight)
        y += 15f
        canvas.drawText("CGST @ 2.5%", MARGIN_X, y, monoLeft)
        canvas.drawText(BillReceiptBuilder.formatRupee(receipt.cgstPaise), rightX, y, monoRight)
        y += 15f
        canvas.drawText("SGST @ 2.5%", MARGIN_X, y, monoLeft)
        canvas.drawText(BillReceiptBuilder.formatRupee(receipt.sgstPaise), rightX, y, monoRight)
        y += 15f
        canvas.drawText("( + ) ROUND OFF  ${BillReceiptBuilder.formatPlain(receipt.roundOffPaise)}", rightX, y, monoRight)
        y += 10f
        y = drawDash(y)

        y += 2f
        canvas.drawText("TOTAL", MARGIN_X, y, totalLeft)
        canvas.drawText(BillReceiptBuilder.formatRupee(receipt.totalPaise), rightX, y, totalRight)
        y += 12f
        y = drawDash(y)

        canvas.drawText("ABOVE PRICES INCLUDE TAXES", centerX, y, monoBoldCenter)
        y += 16f
        canvas.drawText("TOTAL GST", MARGIN_X, y, monoLeft)
        canvas.drawText(BillReceiptBuilder.formatRupee(receipt.totalGstPaise), rightX, y, monoRight)
        y += 15f
        canvas.drawText("NON-TAXABLE", MARGIN_X, y, monoLeft)
        canvas.drawText(BillReceiptBuilder.formatRupee(receipt.nonTaxablePaise), rightX, y, monoRight)
        y += 10f
        y = drawDash(y)

        canvas.drawText("PAID BY:", MARGIN_X, y, monoBoldLeft)
        canvas.drawText(receipt.paidBy, rightX, y, monoBoldRight)
        y += 18f
        canvas.drawText(receipt.footerNote, centerX, y, monoBoldCenter)
        y += 15f
        canvas.drawText(receipt.timeText, centerX, y, subPaint)

        document.finishPage(page)
        val out = ByteArrayOutputStream()
        document.writeTo(out)
        document.close()
        return out.toByteArray()
    }

    private fun wrapText(text: String, maxChars: Int): List<String> {
        val clean = text.trim()
        if (clean.length <= maxChars) return listOf(clean)
        val out = mutableListOf<String>()
        var remaining = clean
        while (remaining.isNotEmpty() && out.size < 2) {
            if (remaining.length <= maxChars || out.size == 1) {
                out += remaining.take(maxChars)
                break
            }
            val splitAt = remaining.lastIndexOf(' ', maxChars).let { if (it > 4) it else maxChars }
            out += remaining.substring(0, splitAt).trim()
            remaining = remaining.substring(splitAt).trimStart()
        }
        return out
    }
}
