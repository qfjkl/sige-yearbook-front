/* ========================================================================
   GLOBAL VARIABLES & STATE
======================================================================== */
const table = document.getElementById('dynamicTable');
let selectedCells = [];
let isMouseDown = false;
let lastSelectedCell = null;
let selectionAnchor = null; // For shift+arrow selection
// We no longer use changeHistory directly; instead we use the UndoManager.
let filters = []; // For filtering
let sortOptions = []; // For sorting
let cellsProperties = {};

let ctrlPressed = false;
let currentInput = null;         // For autocomplete: current input field being edited
let currentHighlightIndex = -1;  // For autocomplete: index of the highlighted suggestion
let suggestionItems = [];        // For autocomplete: current list of suggestion items

// Global modal references (using Bootstrap)
const modalElement = document.getElementById('autocompleteModal');
const autocompleteModal = new bootstrap.Modal(modalElement);
const autocompleteModalInput = document.getElementById('modal-input');
const modalSuggestions = document.getElementById('modal-suggestions');
const mappingModal = new bootstrap.Modal(document.getElementById('mappingModal'));
const addExtraFieldModal = new bootstrap.Modal(document.getElementById('extraFieldModal'));
const styleModal = new bootstrap.Modal(document.getElementById('styleModal'));

let VAR_NAME; // Global variable to track current cell input (if needed)

/* ========================================================================
   UNDO MANAGER & COMMAND CLASSES
======================================================================== */
// The UndoManager holds a stack (LIFO) of commands.
class UndoManager {
  constructor() {
    this.commands = [];
  }
  push(command) {
    this.commands.push(command);
  }
  undo() {
    if (this.commands.length > 0) {
      const cmd = this.commands.pop();
      cmd.undo();
    } else {
      console.log("Nothing to undo.");
    }
  }
}

// Command for merging cells.
class MergeCommand {
  // mergedCells: array of cells involved in the merge (assumed order is left-to-right, top-to-bottom)
  // newColSpan/newRowSpan: the spans applied during merge
  constructor(mergedCells, newColSpan, newRowSpan) {
    // Store a copy of the cells array.
    this.mergedCells = mergedCells.slice();
    this.newColSpan = newColSpan;
    this.newRowSpan = newRowSpan;
    // Assume the first cell is the top‑left cell.
    this.topLeftCell = mergedCells[0];
    // Store original spans.
    this.oldColSpan = parseInt(this.topLeftCell.getAttribute('colspan')) || 1;
    this.oldRowSpan = parseInt(this.topLeftCell.getAttribute('rowspan')) || 1;
    // Save a snapshot of each cell’s content and its position.
    this.cellData = mergedCells.map(cell => ({
      rowIndex: cell.parentElement.rowIndex,
      cellIndex: Array.from(cell.parentElement.cells).indexOf(cell),
      html: cell.innerHTML
    }));
  }
  undo() {
    // Reset the top-left cell.
    const topLeft = this.topLeftCell;
    topLeft.colSpan = this.oldColSpan;
    topLeft.rowSpan = this.oldRowSpan;
    // Restore its content.
    const topLeftData = this.cellData.find(data => 
      data.rowIndex === topLeft.parentElement.rowIndex &&
      data.cellIndex === Array.from(topLeft.parentElement.cells).indexOf(topLeft)
    );
    if (topLeftData) {
      topLeft.innerHTML = topLeftData.html;
    }
    // Reinsert the other cells at their original positions.
    this.cellData.forEach(data => {
      // Skip the top-left cell.
      if (data.rowIndex === topLeft.parentElement.rowIndex &&
          data.cellIndex === Array.from(topLeft.parentElement.cells).indexOf(topLeft)) {
        return;
      }
      const row = table.rows[data.rowIndex];
      if (!row) return;
      const newCell = document.createElement('td');
      newCell.innerHTML = data.html;
      if (data.cellIndex >= row.cells.length) {
        row.appendChild(newCell);
      } else {
        row.insertBefore(newCell, row.cells[data.cellIndex]);
      }
    });
    attachAutoComplete(document.querySelectorAll(".autocomplete-input"));
    attachCellMenu(document.querySelectorAll("#dynamicTable td"));
  }
}

// Command for unmerging a cell.
class UnmergeCommand {
  // cell: the merged cell that was unmerged.
  // oldColSpan/oldRowSpan: the original spans before unmerge.
  constructor(cell, oldColSpan, oldRowSpan) {
    this.cell = cell;
    this.oldColSpan = oldColSpan;
    this.oldRowSpan = oldRowSpan;
    // Save a snapshot of the main cell’s content.
    this.cellData = {
      rowIndex: cell.parentElement.rowIndex,
      cellIndex: Array.from(cell.parentElement.cells).indexOf(cell),
      html: cell.innerHTML
    };
  }
  undo() {
    // Restore the cell’s spans.
    this.cell.colSpan = this.oldColSpan;
    this.cell.rowSpan = this.oldRowSpan;
    // Remove extra cells inserted by unmerge.
    let count = this.oldColSpan - 1;
    while (count > 0 && this.cell.parentElement.cells.length > (Array.from(this.cell.parentElement.cells).indexOf(this.cell) + 1)) {
      this.cell.parentElement.deleteCell(Array.from(this.cell.parentElement.cells).indexOf(this.cell) + 1);
      count--;
    }
    attachAutoComplete(document.querySelectorAll(".autocomplete-input"));
    attachCellMenu(document.querySelectorAll("#dynamicTable td"));
  }
}

// Command for adding a column.
class AddColumnCommand {
  undo() {
    for (let row of table.rows) {
      row.deleteCell(-1);
    }
  }
}

// Command for adding a row.
class AddRowCommand {
  undo() {
    table.deleteRow(-1);
  }
}

// Command for removing a column.
class RemoveColumnCommand {
  // removedCells: array of objects { rowIndex, cellIndex, html }
  constructor(removedCells) {
    this.removedCells = removedCells;
  }
  undo() {
    this.removedCells.forEach(rc => {
      const row = table.rows[rc.rowIndex];
      if (!row) return;
      const newCell = document.createElement('td');
      newCell.innerHTML = rc.html;
      if (rc.cellIndex >= row.cells.length) {
        row.appendChild(newCell);
      } else {
        row.insertBefore(newCell, row.cells[rc.cellIndex]);
      }
    });
    attachAutoComplete(document.querySelectorAll(".autocomplete-input"));
    attachCellMenu(document.querySelectorAll("#dynamicTable td"));
  }
}

// Command for removing a row.
class RemoveRowCommand {
  // rowIndex: the original index; rowHTML: innerHTML of the removed row.
  constructor(rowIndex, rowHTML) {
    this.rowIndex = rowIndex;
    this.rowHTML = rowHTML;
  }
  undo() {
    const newRow = table.insertRow(this.rowIndex);
    newRow.innerHTML = this.rowHTML;
    attachAutoComplete(document.querySelectorAll(".autocomplete-input"));
    attachCellMenu(document.querySelectorAll("#dynamicTable td"));
  }
}

// Create the global UndoManager instance.
const undoManager = new UndoManager();

/* ========================================================================
   UTILITY FUNCTIONS
======================================================================== */
// Clear selected cells and reset selection anchor.
function clearSelectedCells() {
  selectedCells.forEach(cell => cell.classList.remove('selected'));
  selectedCells = [];
  selectionAnchor = null;
}
// Add a cell to the selection if not already selected.
function selectCell(cell) {
  if (!selectedCells.includes(cell)) {
    cell.classList.add('selected');
    selectedCells.push(cell);
  }
}
// Trigger an 'input' event on the given input element.
function triggerInputEvent(inputElement) {
  if (!inputElement) {
    console.error('Input element not found.');
    return;
  }
  const event = new Event('input', { bubbles: true });
  inputElement.dispatchEvent(event);
}

// Helper: Find effective cell mapping for a given row index.
// Returns an array of objects: { cell: <td>, effectiveIndex: <number>, colspan: <number> }
function computeEffectiveColumnMappingForRow(rowIndex) {
    const currentRow = table.rows[rowIndex];
    const mapping = [];
    const occupied = [];
    
    // Mark positions taken by cells from previous rows (vertical merges).
    for (let r = 0; r < rowIndex; r++) {
      const prevRow = table.rows[r];
      let colPointer = 0;
      for (let cell of prevRow.cells) {
        const colspan = parseInt(cell.getAttribute('colspan')) || 1;
        const rowspan = parseInt(cell.getAttribute('rowspan')) || 1;
        if (r + rowspan > rowIndex) {
          for (let i = 0; i < colspan; i++) {
            occupied[colPointer + i] = true;
          }
        }
        colPointer += colspan;
      }
    }
    
    let effectiveIndex = 0;
    for (let cell of currentRow.cells) {
      while (occupied[effectiveIndex]) {
        effectiveIndex++;
      }
      const colspan = parseInt(cell.getAttribute('colspan')) || 1;
      mapping.push({ cell: cell, effectiveIndex: effectiveIndex, colspan: colspan });
      for (let i = 0; i < colspan; i++) {
        occupied[effectiveIndex + i] = true;
      }
      effectiveIndex += colspan;
    }
    return mapping;
  }
  
  // Returns the effective column index of a cell.
  function getEffectiveCellIndex(cell) {
    const rowIndex = cell.parentElement.rowIndex;
    const mapping = computeEffectiveColumnMappingForRow(rowIndex);
    for (let entry of mapping) {
      if (entry.cell === cell) return entry.effectiveIndex;
    }
    return -1;
  }
  
  // Searches in the same row for a cell immediately to the right of the current cell's merged block.
  function findCellToRight(rowIndex, currentColEnd) {
    const mapping = computeEffectiveColumnMappingForRow(rowIndex);
    for (let entry of mapping) {
      if (entry.effectiveIndex === currentColEnd + 1) return entry.cell;
    }
    return null;
  }
  
  // Searches in the same row for a cell immediately to the left.
  function findCellToLeft(rowIndex, currentColStart) {
    const mapping = computeEffectiveColumnMappingForRow(rowIndex);
    // Look for a cell whose span ends exactly at currentColStart.
    for (let entry of mapping) {
      if (entry.effectiveIndex + entry.colspan === currentColStart) return entry.cell;
    }
    return null;
  }
  
  // Searches in rows below for a cell covering the given effective column.
  function findCellBelow(currentRowIndex, targetEffectiveCol) {
    for (let r = currentRowIndex + 1; r < table.rows.length; r++) {
      const mapping = computeEffectiveColumnMappingForRow(r);
      for (let entry of mapping) {
        if (entry.effectiveIndex <= targetEffectiveCol && (entry.effectiveIndex + entry.colspan) > targetEffectiveCol) {
          return entry.cell;
        }
      }
    }
    return null;
  }
  
  // Searches in rows above for a cell covering the given effective column.
  function findCellAbove(currentRowIndex, targetEffectiveCol) {
    for (let r = currentRowIndex - 1; r >= 0; r--) {
      const mapping = computeEffectiveColumnMappingForRow(r);
      for (let entry of mapping) {
        if (entry.effectiveIndex <= targetEffectiveCol && (entry.effectiveIndex + entry.colspan) > targetEffectiveCol) {
          return entry.cell;
        }
      }
    }
    return null;
  }
  
  // Main arrow-key handler.
  document.addEventListener('keydown', (e) => {
    // Do not process if autocomplete modal is open.
    if (modalElement.classList.contains('show')) return;
    if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    
    e.preventDefault();
    if (!lastSelectedCell) return;
    
    // Determine current cell's effective boundaries.
    const currentRowIndex = lastSelectedCell.parentElement.rowIndex;
    const currentEffectiveCol = getEffectiveCellIndex(lastSelectedCell);
    const currentColspan = parseInt(lastSelectedCell.getAttribute('colspan')) || 1;
    const currentRowspan = parseInt(lastSelectedCell.getAttribute('rowspan')) || 1;
    
    // Define the current cell's effective area.
    const currentArea = {
      rowStart: currentRowIndex,
      rowEnd: currentRowIndex + currentRowspan - 1,
      colStart: currentEffectiveCol,
      colEnd: currentEffectiveCol + currentColspan - 1
    };
    
    let targetCell = null;
    
    // For each arrow key, try to find the next cell based on the effective grid.
    if (e.key === 'ArrowRight') {
      // Look in the same row for a cell that starts immediately to the right of currentArea.
      targetCell = findCellToRight(currentRowIndex, currentArea.colEnd);
      if (!targetCell) {
        // If none found, move down one row and try to find a cell covering the same effective column.
        targetCell = findCellBelow(currentRowIndex, currentArea.colStart);
      }
    } else if (e.key === 'ArrowLeft') {
      targetCell = findCellToLeft(currentRowIndex, currentArea.colStart);
      if (!targetCell) {
        targetCell = findCellAbove(currentRowIndex, currentArea.colStart);
      }
    } else if (e.key === 'ArrowDown') {
      // Jump down by current cell's rowspan.
      targetCell = findCellBelow(currentRowIndex, currentArea.colStart);
    } else if (e.key === 'ArrowUp') {
      targetCell = findCellAbove(currentRowIndex, currentArea.colStart);
    }
    
    // If a target cell is found, update selection.
    if (targetCell) {
      if (e.shiftKey) {
        // Extend the selection.
        if (!selectionAnchor) selectionAnchor = lastSelectedCell;
        // Instead of clearing selection, extend it by adding the target cell.
        selectCell(targetCell);
        lastSelectedCell = targetCell;
      } else {
        clearSelectedCells();
        selectCell(targetCell);
        lastSelectedCell = targetCell;
        selectionAnchor = targetCell;
      }
    }
  });
    
// Handle mouse events for cell selection.
table.addEventListener('mousedown', (event) => {
  if (event.target.tagName === 'TD' || event.target.tagName === 'INPUT') {
    isMouseDown = true;
    const cell = event.target.tagName === 'TD' ? event.target : event.target.parentElement;
    if (!ctrlPressed) {
      clearSelectedCells();
      selectionAnchor = cell;
    }
    selectCell(cell);
    lastSelectedCell = cell;
  }
});
table.addEventListener('mouseover', (event) => {
  if (isMouseDown && event.target.tagName === 'TD' && !ctrlPressed) {
    selectCell(event.target);
    lastSelectedCell = event.target;
  }
});
document.addEventListener('mouseup', () => {
  isMouseDown = false;
});

/* ========================================================================
   APPLY FUNCTION FUNCTIONALITY
======================================================================== */

// Safely escape special regex characters for tags
function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Wrap function (remains the same, safe with special characters)
function wrapWithTagIfNeeded(input, tag) {
  const escapedTag = escapeRegExp(tag);
  const pattern = new RegExp(`^${escapedTag}\\([\\s\\S]*\\)$`);
  if (pattern.test(input)) {
    return input; // Already wrapped
  }
  return `${tag}(${input})`;
}

// Robust unwrap function without regex complexity
function unwrapIfTagged(input) {
  const firstParen = input.indexOf('(');
  const lastParen = input.lastIndexOf(')');
  
  if (firstParen > -1 && lastParen === input.length - 1) {
    return input.substring(firstParen + 1, lastParen);
  }
  
  return input;
}

// Event Listener (remains the same, event delegation)
document.querySelector('.dropdown-menu').addEventListener('click', function(event) {
  const clickedItem = event.target;

  if (clickedItem.classList.contains('dropdown-item')) {
    event.preventDefault();

    const tag = clickedItem.textContent.trim();
    let inputValue = VAR_NAME.value.trim();

    if (!inputValue) {
      alert('Champ vide ! Remplissez le champ pour appliquer la fonction.');
      return;
    }

    const escapedTag = escapeRegExp(tag);
    // const pattern = new RegExp(`^${escapedTag}\\(.*\\)$`);

    inputValue = unwrapIfTagged(inputValue);
    VAR_NAME.value = wrapWithTagIfNeeded(inputValue, tag);
    // if (pattern.test(inputValue)) {
    // } else {
    // }
  }
});


/* ========================================================================
   MERGE & UNMERGE CELLS FUNCTIONALITY
======================================================================== */

document.getElementById('mergeCells').addEventListener('click', function(event) {
    event.preventDefault();
    if (selectedCells.length < 2) return;
  
    // For each selected cell, compute its effective area.
    // Each cell contributes a block defined by:
    //   row_start, row_end, col_start, col_end.
    const areas = selectedCells.map(cell => {
      const rowStart = cell.parentElement.rowIndex;
      const rowspan = parseInt(cell.getAttribute('rowspan')) || 1;
      const rowEnd = rowStart + rowspan - 1;
      const colStart = getEffectiveCellIndex(cell);
      const colspan = parseInt(cell.getAttribute('colspan')) || 1;
      const colEnd = colStart + colspan - 1;
      return { cell, rowStart, rowEnd, colStart, colEnd };
    });
  
    // Compute overall bounding rectangle.
    const minRow = Math.min(...areas.map(a => a.rowStart));
    const maxRow = Math.max(...areas.map(a => a.rowEnd));
    const minCol = Math.min(...areas.map(a => a.colStart));
    const maxCol = Math.max(...areas.map(a => a.colEnd));
  
    const totalRows = maxRow - minRow + 1;
    const totalCols = maxCol - minCol + 1;
  
    // Build a grid (2D array) to mark which positions are covered.
    const grid = Array.from({ length: totalRows }, () => Array(totalCols).fill(false));
    
    // Mark positions for each selected cell.
    areas.forEach(area => {
      const startRow = area.rowStart - minRow;
      const endRow = area.rowEnd - minRow;
      const startCol = area.colStart - minCol;
      const endCol = area.colEnd - minCol;
      for (let i = startRow; i <= endRow; i++) {
        for (let j = startCol; j <= endCol; j++) {
          grid[i][j] = true;
        }
      }
    });
    
    // Verify that every cell in the grid is covered.
    let complete = true;
    for (let i = 0; i < totalRows; i++) {
      for (let j = 0; j < totalCols; j++) {
        if (!grid[i][j]) {
          complete = false;
          break;
        }
      }
      if (!complete) break;
    }
    
    if (!complete) {
      alert("Selected cells do not form a contiguous block. Please ensure your selection fully covers a rectangular area.");
      return;
    }
  
    // Identify the top-left cell (with row index = minRow and effective col = minCol).
    let topLeftCell = null;
    for (let area of areas) {
      if (area.rowStart === minRow && area.colStart === minCol) {
        topLeftCell = area.cell;
        break;
      }
    }
    if (!topLeftCell) {
      alert("Could not determine the top-left cell.");
      return;
    }
  
    // Now, push a merge command onto the undo manager.
    // (This example assumes MergeCommand accepts: mergedCells, newColSpan, newRowSpan.)
    undoManager.push(new MergeCommand(selectedCells.slice(), totalCols, totalRows));
  
    // Apply the merge: set the top-left cell's spans.
    topLeftCell.colSpan = totalCols;
    topLeftCell.rowSpan = totalRows;
    const inputElem = topLeftCell.querySelector('input');
    if (inputElem) inputElem.placeholder = 'Merged Cell';
  
    // Remove all other selected cells.
    selectedCells.forEach(cell => {
      if (cell !== topLeftCell) {
        cell.remove();
      }
    });
    clearSelectedCells();
  });  

document.getElementById('unmergeCells').addEventListener('click', (event) => {
  event.preventDefault();
  selectedCells.forEach(cell => {
    if (cell.colSpan > 1 || cell.rowSpan > 1) {
      const colspan = cell.colSpan;
      const rowspan = cell.rowSpan;
      // Push unmerge command.
      undoManager.push(new UnmergeCommand(cell, colspan, rowspan));
      cell.colSpan = 1;
      cell.rowSpan = 1;
      for (let i = 1; i < colspan; i++) {
        const newCell = document.createElement('td');
        newCell.innerHTML = '<input type="text" class="form-control autocomplete-input" placeholder="New Cell">';
        cell.parentElement.insertBefore(newCell, cell.nextSibling);
      }
      for (let i = 1; i < rowspan; i++) {
        const newRow = table.rows[cell.parentElement.rowIndex + i];
        const newCell = document.createElement('td');
        newCell.innerHTML = '<input type="text" class="form-control autocomplete-input" placeholder="New Cell">';
        newRow.insertBefore(newCell, newRow.cells[cell.cellIndex]);
      }
    }
  });
  clearSelectedCells();
});

/* ========================================================================
   ROW & COLUMN MANIPULATION
======================================================================== */
// Add Column
document.getElementById('addColumn').addEventListener('click', (event) => {
  event.preventDefault();
  for (let row of table.rows) {
    const newCell = row.insertCell(-1);
    newCell.innerHTML = '<input type="text" class="form-control autocomplete-input" placeholder="Cell 1">';
  }
  undoManager.push(new AddColumnCommand());
  attachAutoComplete(document.querySelectorAll(".autocomplete-input"));
  attachCellMenu(document.querySelectorAll("#dynamicTable td"));
});
// Add Row
document.getElementById('addRow').addEventListener('click', (event) => {
  event.preventDefault();
  const rowCount = table.rows[0].cells.length;
  const newRow = table.insertRow(-1);
  for (let i = 0; i < rowCount; i++) {
    const newCell = newRow.insertCell(i);
    newCell.innerHTML = '<input type="text" class="form-control autocomplete-input" placeholder="Cell 1">';
  }
  undoManager.push(new AddRowCommand());
  attachAutoComplete(document.querySelectorAll(".autocomplete-input"));
  attachCellMenu(document.querySelectorAll("#dynamicTable td"));
});
// Remove Column
document.getElementById('removeColumn').addEventListener('click', () => {
  if (table.rows[0].cells.length > 1) {
    let removedCells = [];
    Array.from(table.rows).forEach((row, rowIndex) => {
      const cellIndex = row.cells.length - 1;
      const cell = row.cells[cellIndex];
      removedCells.push({ rowIndex: rowIndex, cellIndex: cellIndex, html: cell.innerHTML });
      row.deleteCell(cellIndex);
    });
    undoManager.push(new RemoveColumnCommand(removedCells));
  }
});
// Remove Row
document.getElementById('removeRow').addEventListener('click', () => {
  if (table.rows.length > 1) {
    const rowIndex = table.rows.length - 1;
    const rowHTML = table.rows[rowIndex].innerHTML;
    table.deleteRow(rowIndex);
    undoManager.push(new RemoveRowCommand(rowIndex, rowHTML));
  }
});

/* ========================================================================
   UNDO FUNCTIONALITY
======================================================================== */
document.getElementById('undoAction').addEventListener('click', () => {
  undoManager.undo();
});

/* ========================================================================
   TABLE DATA EXTRACTION
======================================================================== */
function tableToDataObject(tableElement) {
  const data = [];
  const rows = tableElement.querySelectorAll('tr');
  let VERTICAL_MERGING = 0;
  let it = 0;
  rows.forEach(row => {
    const cells = row.querySelectorAll('td, th');
    let dataRow = [];
    cells.forEach(cell => {
      const input = cell.querySelector('input');
      const value = input ? input.value : '';
      if (!value) return;
      const verticalMerging = parseInt(cell.getAttribute('rowspan') || 1);
      if (verticalMerging > 1) {
        if (it === 0) {
          VERTICAL_MERGING = verticalMerging;
          dataRow.push(value);
        } else {
          dataRow.push([value]);
        }
        it++;
      } else {
        if (VERTICAL_MERGING > 0) {
          if ((data.length === 0 || data[data.length - 1].length === 1) &&
              !Array.isArray(dataRow[dataRow.length - 1])) {
            dataRow.push([Array(value)]);
          } else if (Array.isArray(dataRow[dataRow.length - 1])) {
            dataRow.at(-1).at(-1).push(value);
          } else {
            dataRow.push(value);
          }
        } else {
          it = 0;
          dataRow.push(value);
        }
      }
    });
    if (dataRow.length > 0) {
      if (VERTICAL_MERGING === 0 || data.length === 0) {
        data.push(dataRow);
      } else {
        data[data.length - 1][1].push(dataRow);
      }
    }
    if (VERTICAL_MERGING > 0) VERTICAL_MERGING -= 1;
  });
  return data;
}

/* ========================================================================
   AUTOCOMPLETE FEATURE & CELL MENU
======================================================================== */
function filterSuggestions(query) {
  if (allTablesProps.length === 0) {
    console.log("allTablesProps is empty: " + JSON.stringify(allTablesProps, null));
  }
  if (!query) return [];
  return allTablesProps.filter(key => key.toLowerCase().includes(query.toLowerCase()));
}
function showSuggestions(query) {
  const suggestions = filterSuggestions(query);
  currentHighlightIndex = -1;
  modalSuggestions.innerHTML = '';
  if (suggestions.length > 0) {
      suggestions.forEach((suggestion, index) => {
          const item = document.createElement('button');
          item.classList.add('list-group-item', 'list-group-item-action', 'd-flex', 'justify-content-between', 'align-items-center');
          item.style.display = 'flex';
          item.style.justifyContent = 'center';
          const [leftText, rightText] = suggestion.split(".").map(part => part.trim());
          const leftSpan = document.createElement('span');
          leftSpan.textContent = leftText || '';
          leftSpan.style.color = '#28a745';
          const rightSpan = document.createElement('span');
          rightSpan.textContent = rightText || '';
          rightSpan.style.color = '#20c997';
          item.appendChild(leftSpan);
          if (rightText) {
              item.appendChild(rightSpan);
          }
          item.addEventListener('click', () => {
              if (allTablesPropsWithTypes.hasOwnProperty(suggestion)){
                currentInput.value = `[[${suggestion}]]`;
              } else{
                currentInput.value = suggestion;
              }
              triggerInputEvent(currentInput);
              autocompleteModal.hide();
          });
          item.setAttribute('data-index', index);
          modalSuggestions.appendChild(item);
      });
      // autocompleteModal.show();
  }
}

function highlightSuggestion(index) {
  suggestionItems = modalSuggestions.querySelectorAll('.list-group-item');
  suggestionItems.forEach(item => item.classList.remove('highlight-selection'));
  if (index >= 0 && index < suggestionItems.length) {
    const highlightedItem = suggestionItems[index];
    highlightedItem.classList.add('highlight-selection');
    highlightedItem.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function selectElement() {
	suggestionItems = modalSuggestions.querySelectorAll('.list-group-item');
	if (currentHighlightIndex >= 0 && currentHighlightIndex < suggestionItems.length) {
		let selectedItem = suggestionItems[currentHighlightIndex];
		const texts = Array.from(selectedItem.querySelectorAll('span')).map(el => el.textContent);
      	const tableNameAndColumn = texts.join('.'); 
      	if (allTablesPropsWithTypes.hasOwnProperty(tableNameAndColumn)){
        	currentInput.value = `[[${tableNameAndColumn}]]`;
      	} else{
			currentInput.value = autocompleteModalInput.value;
		}
	
	} else if (allTablesPropsWithTypes.hasOwnProperty(autocompleteModalInput.value)) {
		currentInput.value = `[[${autocompleteModalInput.value}]]`;
	} else{
		currentInput.value = autocompleteModalInput.value;
    }
    triggerInputEvent(currentInput);

}
function addAutoComplete(input) {
  input.addEventListener('focus', function () {
    currentInput = input;
    console.log("TEXT ",autocompleteModalInput.value);
    autocompleteModalInput.value = unwrapIfTagged(currentInput.value.trim()).replace(/^\[+|\]+$/g, '');
    console.log("UNWRAPED TEXT ",autocompleteModalInput.value);
    showSuggestions(autocompleteModalInput.value);
    autocompleteModal.show();
  });
}
function attachAutoComplete(inputs) {
  inputs.forEach(input => addAutoComplete(input));
}
function attachCellMenu(cells) {
  cells.forEach(cell => {
    const childElmt = cell.querySelector('.autocomplete-input');
    if (!childElmt) {
      console.warn('No child element found for cell:', cell);
      return;
    }
    cell.addEventListener('click', () => {
      const cellInput = cell.querySelector('.autocomplete-input');
      if (cellInput) {
        currentInput = cellInput;
        VAR_NAME = cellInput;
      }
    });
    childElmt.addEventListener('focus', (event) => {
      event.stopPropagation();
      const cellEvent = new Event('click', { bubbles: true, cancelable: true });
      cell.dispatchEvent(cellEvent);
    });
  });
}
autocompleteModalInput.addEventListener('input', () => {
  const query = autocompleteModalInput.value;
  showSuggestions(query);
});

autocompleteModalInput.addEventListener('keydown', (event) => {
  suggestionItems = modalSuggestions.querySelectorAll('.list-group-item');
  if (event.key === 'ArrowDown') {
    currentHighlightIndex = (currentHighlightIndex + 1) % suggestionItems.length;
    highlightSuggestion(currentHighlightIndex);
    event.preventDefault();
  } else if (event.key === 'ArrowUp') {
    currentHighlightIndex = (currentHighlightIndex - 1 + suggestionItems.length) % suggestionItems.length;
    highlightSuggestion(currentHighlightIndex);
    event.preventDefault();
  } else if (event.key === 'Enter') {
    selectElement();
    autocompleteModal.hide();
    event.preventDefault();
  }
});
document.querySelector('.choose-selection').addEventListener('click', (event) => {
	selectElement();
  	event.preventDefault();
});
modalElement.addEventListener('shown.bs.modal', () => {
  if (currentInput.value.trim() !== '') {
    const highlightedItem = modalSuggestions.querySelector('.list-group-item');
    if (highlightedItem) highlightedItem.classList.add('highlight-selection');
  }
});

/* ========================================================================
   FILTER FUNCTIONALITY
======================================================================== */
function updateValueInput(columnInputElement) {
  const types = {
    varchar: "text", nvarchar: "text", char: "text", nchar: "text",
    text: "text", tinyint: "number", smallint: "number", int: "number",
    bigint: "number", decimal: "number", numeric: "number", real: "number",
    float: "number", money: "number", smallmoney: "number", bit: "checkbox",
    date: "date", datetime: "datetime-local", smalldatetime: "datetime-local",
    time: "time", timestamp: "text", uniqueidentifier: "text", xml: "text",
    binary: "file", varbinary: "file", image: "file"
  };
  const row = columnInputElement.closest("tr");
  const typeInput = row.querySelector(".type-input");
  const valueInput = row.querySelector(".value-input");
  if (!typeInput || !valueInput) {
    console.error("type-input or value-input element not found in the same row.");
    return;
  }
  const columnValueRaw = columnInputElement.value.trim();
  const columnKey = unwrapIfTagged(columnValueRaw).trim().replace(/^\[+|\]+$/g, '');
  const sqlType = allTablesPropsWithTypes[columnKey] || "varchar";
  typeInput.value = sqlType;
  valueInput.type = types[sqlType] || "text";
  valueInput.placeholder = `Enter ${sqlType} value`;
  valueInput.removeAttribute("pattern");
  if (["decimal", "numeric", "real", "float"].includes(sqlType)) {
    valueInput.setAttribute("step", "any");
  } else if (["tinyint", "smallint", "int", "bigint"].includes(sqlType)) {
    valueInput.setAttribute("step", "1");
  } else if (sqlType === "bit") {
    valueInput.checked = false;
  }
  console.log(`Updated value-input for column "${columnValue}" to type "${sqlType}"`);
}
function addFilterRow() {
  const filterTableBody = document.getElementById('filterTableBody');
  const rowId = `row-${Date.now()}`;
  const row = document.createElement('tr');
  row.id = rowId;
  row.innerHTML = `
      <td>
          <input type="text" class="form-control shadow-sm column-input" placeholder="Column Name">
      </td>
      <td>
          <input type="text" class="form-control shadow-sm type-input" readonly>
      </td>
       <td>
           <select class="form-select shadow-sm operator-select">
               <option value="=">=</option>
               <option value="<>">!=</option>
               <option value="STARTS_WITH">Début de texte</option>
               <option value="ENDS_WITH">Fin de texte</option>
               <option value="IS NULL">IS NULL</option>
               <option value="IS NOT NULL">IS NOT NULL</option>
           </select>
       </td>
      <td>
          <input type="text" class="form-control shadow-sm value-input" placeholder="Enter value">
      </td>
      <td>
          <button class="btn btn-danger btn-sm shadow-sm btn-remove" onclick="removeFilterRow(this)">
              <i class="bi bi-x-lg"></i>
          </button>
      </td>
  `;
  filterTableBody.appendChild(row);
  attachAutoComplete(row.querySelectorAll(".column-input"));
  row.querySelector(".column-input").addEventListener('input', (event) => {
      updateValueInput(event.target);
  });
}
function removeFilterRow(button) {
  const row = button.closest("tr");
  row.remove();
}
function saveFilters() {
  const showPreviewTab = () => {
    const tabBtn = document.getElementById("filters-preview-tab");
    if (!tabBtn || !window.bootstrap || !bootstrap.Tab) return;
    try { bootstrap.Tab.getOrCreateInstance(tabBtn).show(); } catch {}
  };

  const setPreviewMessage = (msg) => {
    const container = document.getElementById("filtersPreviewContainer");
    if (!container) return;
    container.innerHTML = "";
    const p = document.createElement("p");
    p.className = "text-muted mb-0";
    p.textContent = String(msg || "");
    container.appendChild(p);
  };

  const setPreviewHtml = (html) => {
    const container = document.getElementById("filtersPreviewContainer");
    if (!container) return;
    container.innerHTML = html || '<p class="text-muted mb-0">No preview yet.</p>';
  };

  const setPreviewLoading = () => setPreviewMessage("Generating preview…");

  const blocksPane = document.getElementById("filtersBlocksPane");
  const blocksActive = blocksPane && blocksPane.classList.contains("active");
  if (blocksActive) {
    const ok = window.filter_logic && window.filter_logic.ok;
    if (!ok) {
      alert("Please compile and fix issues before saving Blocks filters.");
      return;
    }

    showPreviewTab();
    setPreviewLoading();

    const tableIdInput = document.querySelector(".table-id");
    const table_id = tableIdInput ? String(tableIdInput.value || "").trim() : "";
    if (!table_id) {
      setPreviewMessage("Table ID is required to preview results.");
      return;
    }

    const aggregateFuncEl = document.querySelector(".table_aggregate_func");
    const aggregateFunc = aggregateFuncEl ? String(aggregateFuncEl.value || "").trim() : "";

    let templateHtml = extractTemplateFromTable(table);
    templateHtml = templateHtml.replace(/<\/?tbody[^>]*>/gi, "");

    const spinnerModalEl = document.getElementById("spinnerModal");
    const spinnerModal = (spinnerModalEl && window.bootstrap)
      ? bootstrap.Modal.getOrCreateInstance(spinnerModalEl, { backdrop: "static", keyboard: true })
      : null;

    if (spinnerModal) spinnerModal.show();

    const payload = {
      table_id: table_id,
      aggregate_function: aggregateFunc,
      table_html_template: templateHtml,
      sort_params: sortOptions,
      filter_logic: window.filter_logic,
      filter_params: filters,
      saved_mappings: (typeof savedMappings !== "undefined" && savedMappings) ? savedMappings : {}
    };

    fetch("/save-table-v2", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    })
      .then(response => {
        if (spinnerModal) spinnerModal.hide();
        if (!response.ok) throw new Error("Server error: " + response.statusText);
        return response.json();
      })
      .then(responseData => {
        if (spinnerModal) spinnerModal.hide();
        if (responseData && responseData.error) {
          setPreviewMessage("Error: " + responseData.error);
          return;
        }

        if (responseData && responseData.html_table) {
          setPreviewHtml(responseData.html_table);

          const previewContainer = document.getElementById("htmlTableContainer");
          if (previewContainer) previewContainer.innerHTML = responseData.html_table;
        } else {
          setPreviewMessage("No preview returned by server.");
        }
      })
      .catch(error => {
        if (spinnerModal) spinnerModal.hide();
        console.error("Error generating preview:", error);
        setPreviewMessage("Error generating preview: " + (error && error.message ? error.message : String(error)));
      });

    return;
  }

  const operatorNeedsValue = (op) => !(op === "IS NULL" || op === "IS NOT NULL");
  const parseValuesFromInput = (valueInput) => {
    const rawJson = valueInput && valueInput.dataset ? valueInput.dataset.values : null;
    if (rawJson) {
      try {
        const arr = JSON.parse(rawJson);
        if (Array.isArray(arr)) return arr.map(String);
      } catch {}
    }
    const txt = String((valueInput && valueInput.value) || "");
    return txt.split(",").map(s => s.trim()).filter(Boolean);
  };

  const nextFilters = [];
  const filterLogicTerms = [];
  const filtersContainer = document.getElementById("filters");
  if (filtersContainer) filtersContainer.innerHTML = "";

  const filterRows = document.querySelectorAll("#filterTableBody tr");
  filterRows.forEach(row => {
    const column = row.querySelector(".column-input") ? String(row.querySelector(".column-input").value || "").trim() : "";
    if (!column) return;

    const type = row.querySelector(".type-input") ? String(row.querySelector(".type-input").value || "") : "";
    const opSelect = row.querySelector(".operator-select");
    const operatorRaw = opSelect ? String(opSelect.value || "=") : "=";
    const operator = (operatorRaw === "!=") ? "<>" : operatorRaw;
    const cmp = (operatorRaw === "<>" || operatorRaw === "!=") ? "!=" : operatorRaw;

    const rawColumn = unwrapIfTagged(column).trim().replace(/^\[+|\]+$/g, "");
    const dotIdx = rawColumn.indexOf(".");
    const colTable = dotIdx > 0 ? rawColumn.slice(0, dotIdx) : "";
    const colName = (dotIdx > 0 && dotIdx < rawColumn.length - 1) ? rawColumn.slice(dotIdx + 1) : "";

    const valueInput = row.querySelector(".value-input");
    const values = operatorNeedsValue(operator) ? parseValuesFromInput(valueInput) : [];

    if (operator === "IS NULL") {
      nextFilters.push({ column, type, operator: "=", value: null });
      if (colTable && colName) filterLogicTerms.push({ kind: "condition", table: colTable, column: colName, type, cmp: "IS NULL", values: [] });
    } else if (operator === "IS NOT NULL") {
      nextFilters.push({ column, type, operator: "<>", value: null });
      if (colTable && colName) filterLogicTerms.push({ kind: "condition", table: colTable, column: colName, type, cmp: "IS NOT NULL", values: [] });
    } else if (operator === "STARTS_WITH" || operator === "ENDS_WITH") {
      if (values.length === 0) return;
      const v = String(values[0]);
      const pattern = (operator === "STARTS_WITH") ? `${v}%` : `%${v}`;
      nextFilters.push({ column, type, operator: "like", value: pattern });
      if (colTable && colName) filterLogicTerms.push({ kind: "condition", table: colTable, column: colName, type, cmp: operator, values: [v] });
    } else if (operator === "=") {
      if (values.length === 0) return;
      if (values.length === 1) nextFilters.push({ column, type, operator: "=", value: values[0] });
      else nextFilters.push({ column, type, operator: "in", value: values });
      if (colTable && colName) filterLogicTerms.push({ kind: "condition", table: colTable, column: colName, type, cmp: "=", values: values.map(String) });
    } else if (operator === "<>") {
      if (values.length === 0) return;
      if (values.length === 1) nextFilters.push({ column, type, operator: "<>", value: values[0] });
      else values.forEach(v => nextFilters.push({ column, type, operator: "<>", value: v }));
      if (colTable && colName) filterLogicTerms.push({ kind: "condition", table: colTable, column: colName, type, cmp: "!=", values: values.map(String) });
    } else {
      if (values.length === 0) return;
      nextFilters.push({ column, type, operator: operator, value: values[0] });
      if (colTable && colName) filterLogicTerms.push({ kind: "condition", table: colTable, column: colName, type, cmp: cmp, values: [String(values[0])] });
    }
  });

  filters.splice(0, filters.length, ...nextFilters);

  if (filtersContainer && nextFilters.length) {
    for (const f of nextFilters) {
      const filterDiv = document.createElement("div");
      filterDiv.className = "filter-item mb-2";
      filterDiv.textContent = `${f.column} (${f.type}) ${f.operator} ${Array.isArray(f.value) ? f.value.join(', ') : f.value}`;
      filtersContainer.appendChild(filterDiv);
    }
  }

  // Canonical payload (v1): always keep a Blockly workspaceXml for persistence,
  // even when the user edited filters in Table mode.
  const buildFilterLogicWorkspaceXmlFromTerms = (terms) => {
    const esc = (s) => String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&apos;");

    const mkValLabel = (cmp, values) => {
      if (cmp === "IS NULL" || cmp === "IS NOT NULL") return "(none)";
      if (!values || values.length === 0) return "Select value(s)";
      if (cmp === ">=" || cmp === ">" || cmp === "<" || cmp === "<=" || cmp === "STARTS_WITH" || cmp === "ENDS_WITH") return String(values[0] || "");
      if (values.length === 1) return String(values[0]);
      return `${values.length} values`;
    };

    const mkData = (values) => esc(JSON.stringify({ values: Array.isArray(values) ? values : [], manual: false }));

    const mkOpBlock = (nextXml) => `<block type=\"op_and\">${nextXml ? `<next>${nextXml}</next>` : ""}</block>`;

    const mkCondBlock = (c, nextXml) => {
      const col = `[[${c.table}.${c.column}]]`;
      const cmp = String(c.cmp || "=");
      const values = Array.isArray(c.values) ? c.values.map(String) : [];
      const type = String(c.type || "");
      const valLabel = mkValLabel(cmp, values);

      return [
        `<block type=\"term_condition\">`,
        `<field name=\"COL\">${esc(col)}</field>`,
        `<field name=\"CMP\">${esc(cmp)}</field>`,
        `<field name=\"VAL\">${esc(valLabel)}</field>`,
        `<field name=\"TYPE\">${esc(type)}</field>`,
        `<data>${mkData(values)}</data>`,
        nextXml ? `<next>${nextXml}</next>` : "",
        `</block>`
      ].join("");
    };

    const chain = Array.isArray(terms) ? terms.filter(Boolean) : [];
    if (chain.length === 0) return "<xml></xml>";

    let xml = "";
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      if (i === chain.length - 1) xml = mkCondBlock(chain[i], "");
      else xml = mkCondBlock(chain[i], mkOpBlock(xml));
    }

    return `<xml xmlns=\"https://developers.google.com/blockly/xml\"><block type=\"where_root\" x=\"30\" y=\"30\"><statement name=\"BODY\">${xml}</statement></block></xml>`;
  };

  window.filter_logic = {
    version: 1,
    workspaceXml: buildFilterLogicWorkspaceXmlFromTerms(filterLogicTerms),
    expr: filterLogicTerms.length ? { kind: "chain", op: "AND", terms: filterLogicTerms } : null,
    ok: true,
    issues: []
  };


  // Regenerate table preview inside the Filters modal
  showPreviewTab();
  setPreviewLoading();

  const tableIdInput = document.querySelector(".table-id");
  const table_id = tableIdInput ? String(tableIdInput.value || "").trim() : "";
  if (!table_id) {
    setPreviewMessage("Table ID is required to preview results.");
    return;
  }

  const aggregateFuncEl = document.querySelector(".table_aggregate_func");
  const aggregateFunc = aggregateFuncEl ? String(aggregateFuncEl.value || "").trim() : "";

  let templateHtml = extractTemplateFromTable(table);
  templateHtml = templateHtml.replace(/<\/?tbody[^>]*>/gi, "");

  const spinnerModalEl = document.getElementById("spinnerModal");
  const spinnerModal = (spinnerModalEl && window.bootstrap)
    ? bootstrap.Modal.getOrCreateInstance(spinnerModalEl, { backdrop: "static", keyboard: true })
    : null;

  if (spinnerModal) spinnerModal.show();

  const payload = {
    table_id: table_id,
    aggregate_function: aggregateFunc,
    table_html_template: templateHtml,
    sort_params: sortOptions,
    filter_logic: window.filter_logic,
    filter_params: filters,
    saved_mappings: (typeof savedMappings !== "undefined" && savedMappings) ? savedMappings : {}
  };

  fetch("/save-table-v2", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  })
    .then(response => {
      if (spinnerModal) spinnerModal.hide();
      if (!response.ok) throw new Error("Server error: " + response.statusText);
      return response.json();
    })
    .then(responseData => {
      if (spinnerModal) spinnerModal.hide();
      if (responseData && responseData.error) {
        setPreviewMessage("Error: " + responseData.error);
        return;
      }

      if (responseData && responseData.html_table) {
        setPreviewHtml(responseData.html_table);

        // Keep Preview Modal in sync too
        const previewContainer = document.getElementById("htmlTableContainer");
        if (previewContainer) previewContainer.innerHTML = responseData.html_table;
      } else {
        setPreviewMessage("No preview returned by server.");
      }
    })
    .catch(error => {
      if (spinnerModal) spinnerModal.hide();
      console.error("Error generating preview:", error);
      setPreviewMessage("Error generating preview: " + (error && error.message ? error.message : String(error)));
    });
}
document.querySelector('.save-filter-btn').addEventListener("click", () => {
  saveFilters();
});

/* ========================================================================
   SORT FUNCTIONALITY
======================================================================== */
document.getElementById('addSort').addEventListener('click', () => {
  addSortRow();
});
function addSortRow() {
  const sortTableBody = document.getElementById('sortTableBody');
  const rowId = `row`;
  const row = document.createElement('tr');
  row.id = rowId;
  row.innerHTML = `
      <td>
          <input type="text" class="form-control shadow-sm sort-input" placeholder="Column Name">
      </td>
      <td>
          <select class="form-select shadow-sm">
              <option value="asc">ASC</option>
              <option value="desc">DESC</option>
          </select>
      </td>
      <td>
          <button class="btn btn-outline-danger btn-sm shadow-sm btn-remove" onclick="removeSortRow('${rowId}')">
              <i class="bi bi-x-lg"></i>
          </button>
      </td>
  `;
  sortTableBody.appendChild(row);
  attachAutoComplete(document.querySelectorAll('.sort-input'));
}
function removeSortRow(rowId) {
  const row = document.getElementById(rowId);
  if (row) row.remove();
}
function saveSort() {
  const sortContainer = document.getElementById('sortTableBody');
  const rows = sortContainer.querySelectorAll('.row');
  const newSortOptions = [];
  rows.forEach(row => {
      const columnName = row.querySelector('.sort-input').value.trim();
      const sortOrder = row.querySelector('.form-select').value;
      if (columnName) {
          newSortOptions.push({ column: columnName, order_by: sortOrder });
      }
  });
  sortOptions = newSortOptions;
  console.log('Saved Sort Options:', sortOptions);
  const modal = document.getElementById('sortModal');
  const bootstrapModal = bootstrap.Modal.getInstance(modal);
  bootstrapModal.hide();
}
document.querySelector('.save-sort-btn').addEventListener('click', saveSort);

/* ========================================================================
   EXTRA FIELD & STYLE MODALS
======================================================================== */
document.getElementById("addExtraField").addEventListener("click", (event) => {
  event.preventDefault();
  addExtraFieldModal.show();
});
document.getElementById("showStyleModal").addEventListener("click", (event) => {
  event.preventDefault();
  styleModal.show();
});

/* ========================================================================
   SAVE TABLE FUNCTIONALITY
======================================================================== */

// Helper function to extract template from table
function extractTemplateFromTable(tableElement) {
    const clonedTable = tableElement.cloneNode(true);
    
    // Replace input elements with their values
    const inputs = clonedTable.querySelectorAll('input.form-control');
    inputs.forEach(input => {
        const value = input.value || '';
        const textNode = document.createTextNode(value);
        input.parentNode.replaceChild(textNode, input);
    });
    
    return clonedTable.outerHTML;
}

document.querySelector(".save_table").addEventListener("click", (event) => {
    event.preventDefault();
    const spinnerModalEl = document.getElementById("spinnerModal");
    const spinnerModal = new bootstrap.Modal(spinnerModalEl, {
      backdrop: "static",
      keyboard: true,
    });
    
    const previewContainer = document.getElementById("htmlTableContainer");
    const previewModalEl = document.getElementById("previewModal");
    const previewModal = new bootstrap.Modal(previewModalEl);

    // Show the spinner modal before starting the fetch request.
    spinnerModal.show();

    // Retrieve input values.
    const aggregateFunc = document.querySelector('.table_aggregate_func').value.trim();
    const tableIdInput = document.querySelector('.table-id');
    const table_id = tableIdInput.value.trim();
    
    // Validate required inputs.
    if (!table_id) {
      // Add tooltip attributes to highlight the invalid input.
      tableIdInput.setAttribute('data-bs-toggle', 'tooltip');
      tableIdInput.setAttribute('data-bs-placement', 'top');
      tableIdInput.setAttribute('title', 'Table ID is required!');
      
      // Initialize (or update) the tooltip.
      const tooltip = bootstrap.Tooltip.getInstance(tableIdInput) || new bootstrap.Tooltip(tableIdInput);
      tooltip.show();
      
      // Focus the input so the user sees where to correct.
      tableIdInput.focus();
      return;
    } else {
      // Hide any previous tooltip if the input is valid.
      const tooltip = bootstrap.Tooltip.getInstance(tableIdInput);
      if (tooltip) {
        tooltip.hide();
      }
    }
  
    // Extract HTML template from WYSIWYG editor
    let templateHtml = extractTemplateFromTable(table);
    templateHtml = templateHtml.replace(/<\/?tbody[^>]*>/gi, '');
    console.log("Extracted Template HTML without tbody:", templateHtml);

  
    // Prepare the payload for new endpoint.
    const data = {
      table_id: table_id,
      aggregate_function: aggregateFunc,
      table_html_template: templateHtml,
      sort_params: sortOptions,
      filter_logic: (typeof window.filter_logic !== "undefined" ? window.filter_logic : null),
      filter_params: filters,
      saved_mappings: savedMappings || {}
    };
  
    console.log("Payload:", data);
  
    // Send the data to the new async endpoint.
    fetch("/save-table-v2", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    })
      .then(response => {
        spinnerModal.hide();
        if (!response.ok) {
          throw new Error("Server error: " + response.statusText);
        }
        return response.json();
      })
      .then(responseData => {
        // Hide the spinner modal when the response is received.
        spinnerModal.hide();
        if (responseData.error) {
          alert('Error: ' + responseData.error);
        } else {
          preview = confirm(responseData.message+"\nWould you like previsualize the table?");
          if (preview){
            previewContainer.innerHTML = responseData.html_table;
            previewModal.show();
          }
        }
      })
      .catch(error => {
        // Hide the spinner modal on error.
        spinnerModal.hide();
        console.error("Error saving table:", error);
        alert("Error saving table: " + error.message);
      });

  });

// Template validation button handler
document.getElementById('validateTemplateBtn').addEventListener('click', function() {
    const dynamicTable = document.getElementById('dynamicTable');
    const templateHtml = extractTemplateFromTable(dynamicTable);
    
    fetch('/validate-template', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
            table_html_template: templateHtml
        })
    })
    .then(response => response.json())
    .then(data => {
        if (data.valid) {
            alert('✓ Template is valid!\n\nHeader variables: ' + 
                  data.header_vars.join(', ') + '\n\nBody variables: ' + 
                  data.body_vars.join(', '));
        } else {
            alert('✗ Template validation failed:\n\n' + data.error);
        }
    })
    .catch(error => {
        alert('Error validating template: ' + error);
    });
});
    
/* ========================================================================
   UNDO FUNCTIONALITY
======================================================================== */
document.getElementById('undoAction').addEventListener('click', () => {
  undoManager.undo();
});

/* ========================================================================
   TABLE DATA EXTRACTION
======================================================================== */
function tableToDataObject(tableElement) {
    const tableData = [];
    const rows = tableElement.querySelectorAll('tr');
    let VERTICAL_MERGING = 0;
    
    rows.forEach(row => {
      const cells = row.querySelectorAll('td, th');
      let dataRow = [];
      let isSubRow = false;
    
      cells.forEach(cell => {
          const input = cell.querySelector('input');
          const value = input ? input.value : '';
          if (!value) return;
          const verticalMerging = parseInt(cell.getAttribute('rowspan') || 1);
          if (verticalMerging > 1) {
              dataRow.push(value);
              VERTICAL_MERGING = verticalMerging;
          } else {
            
              if(VERTICAL_MERGING > 1 && !Array.isArray(dataRow.at(-1))){
                  dataRow.push([]);
              }

              if(Array.isArray(dataRow.at(-1)) && !isSubRow){
                  dataRow.at(-1).push([value]);
                  isSubRow = true;
                } else if(isSubRow){
                  dataRow.at(-1)[0].push(value);
              } else{
                  dataRow.push(value);
              } 
          }
      });
      
      if (dataRow.length > 0) {
          if (VERTICAL_MERGING === 0  || tableData.length === 0) {
              tableData.push(dataRow);
          } else {
              tableData.at(-1).at(-1).push(dataRow);
          }
      } else{
          tableData.push(dataRow);
      }

      if(VERTICAL_MERGING > 0) VERTICAL_MERGING -= 1; 
    });

    return tableData;
}

/* ========================================================================
   INITIALIZATION
======================================================================== */
attachAutoComplete(document.querySelectorAll('.autocomplete-input'));
attachCellMenu(document.querySelectorAll("#dynamicTable td"));

document.getElementById("exportBtn").addEventListener("click", function () {
  const exportFormat = document.getElementById("exportFormat").value;
  const tableHtml = document.getElementById("htmlTableContainer").innerHTML;
  
  fetch("/export-table", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"  // Sending JSON
    },
    body: JSON.stringify({ format: exportFormat, table: tableHtml })
  })
    .then(response => {
      // Process the response as a blob
      if (!response.ok) {
        throw new Error("Export failed: " + response.statusText);
      }
      return response.blob();
    })
    .then(blob => {
      // Create a temporary download link and trigger the download
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.style.display = "none";
      a.href = url;
      
      let filename = "generated_table";
      if (exportFormat === "docx") {
        filename += ".docx";
      } else if (exportFormat === "excel") {
        filename += ".xlsx";
      } else if (exportFormat === "json") {
        filename += ".json";
      }
      else if (exportFormat === "stata") {
        filename += ".dta";
      }
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
    })
    .catch(error => {
      alert("Export error: " + error.message);
    });
});
